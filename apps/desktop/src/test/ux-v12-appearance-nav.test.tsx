// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreEvent, MmBridge } from '../api/types';
import { MessageBubble } from '../components/feed/MessageBubble';
import SettingsPanel from '../components/SettingsPanel';
import { useMessageLayout } from '../hooks/useMessageLayout';
import { useThreadSession } from '../hooks/useThreadSession';
import { parseNavigateChannelEvent } from '../lib/navTarget';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = resolve(SRC, '..');
const read = (p: string) => readFileSync(p, 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|rgba?\(/i;

afterEach(() => {
  cleanup();
  delete window.mmApi;
  delete document.documentElement.dataset.messageLayout;
  vi.restoreAllMocks();
});

describe('REQ-02: размер шрифта уведомлений в SettingsPanel / PolicySection', () => {
  it('загружает toast_font_size из GET /settings/notifications, обновляет по SSE и шлёт PATCH', async () => {
    const patchCalls: Array<{ path: string; body: unknown }> = [];
    const listeners: Array<(ev: CoreEvent) => void> = [];
    window.mmApi = {
      request: vi.fn(async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === '/settings/notifications' && (!init?.method || init.method === 'GET')) {
          return { settings: { silent_toasts: true, mention_override: true, mention_sound: true, alert_auto_detect: true, toast_font_size: 18 } };
        }
        if (path === '/settings/notifications' && init?.method === 'PATCH') {
          patchCalls.push({ path, body: init.body });
          return { ok: true };
        }
        if (path === '/settings/llm/models') return { models: [], llm_available: true };
        if (path === '/channels') return { channels: [] };
        if (path === '/mute/rules') return { rules: [] };
        return {};
      }) as MmBridge['request'],
      status: async () => ({ state: 'ready', port: 3100, pid: 1, dataDir: '/tmp', restarts: 0 }),
      onEvent: (cb) => { listeners.push(cb); return () => {}; },
    };

    render(<SettingsPanel threadId="t1" channelId="ch1" channelName="general" />);
    const slider = (await screen.findByTestId('toast-font-size-slider')) as HTMLInputElement;
    expect(slider.min).toBe('12');
    expect(slider.max).toBe('22');
    await waitFor(() => expect(slider.value).toBe('18'));

    fireEvent.change(slider, { target: { value: '20' } });
    expect(slider.value).toBe('20');
    await waitFor(() => expect(patchCalls).toHaveLength(1));
    expect((patchCalls[0].body as { toast_font_size?: number }).toast_font_size).toBe(20);

    act(() => {
      for (const fn of listeners) fn({ type: 'settings.updated', scope: 'notifications', settings: { toast_font_size: 14 } });
    });
    await waitFor(() => expect(slider.value).toBe('14'));
  });
});

describe('REQ-06 & T-GUI-00.1: хвостики сообщений в bubbles.css и отсутствие цветовых литералов', () => {
  it('bubbles.css: нет запрета хвостиков в list, двухслойные ::before + ::after без привязки к data-feed="bubbles"', () => {
    const css = stripComments(read(join(SRC, 'styles', 'bubbles.css')));
    expect(css).not.toMatch(/:root\[data-feed="list"\]\s*\.message::after\s*\{\s*content:\s*none;/);
    expect(css).toContain(':root:is([data-bubble-tail="on"], [data-bubble-tail="true"])');
    expect(css).toContain('::before');
    expect(css).toContain('::after');
    expect(css).not.toMatch(/:root\[data-feed="bubbles"\]:is\(\[data-bubble-tail=/);
    expect(css).toMatch(/:root\[data-feed="list"\]:is\(\[data-bubble-tail="on",\s*\[data-bubble-tail="true"\]\]|\[data-bubble-tail="on"\],\s*\[data-bubble-tail="true"\]\)\s*\.feed-row/);
    expect(css).toContain('width: min(100%, var(--bubble-max-w))');
  });

  it('0 цветовых литералов в новых и модифицированных файлах (T-GUI-00.1)', () => {
    const files = [
      'src/styles/bubbles.css',
      'src/styles/permalink-preview.css',
      'src/components/feed/BotHeader.tsx',
      'src/components/feed/PermalinkPreviewCard.tsx',
      'src/components/feed/ThreadParticipantsStack.tsx',
    ];
    for (const rel of files) {
      const raw = read(join(DESKTOP, rel));
      expect(raw.match(COLOR_LITERAL), `литерал цвета в ${rel}`).toBeNull();
    }
    // В ux-v8.css после строки 11 новых литералов цвета нет
    const uxTail = read(join(SRC, 'styles', 'ux-v8.css')).split('\n').slice(11).join('\n');
    expect(uxTail.match(COLOR_LITERAL)).toBeNull();
  });
});

describe('REQ-07: message_layout (compact_slack / card_top), bootstrap и virtualizer', () => {
  it('index.html содержит messageLayout, useFeedVirtualizer отслеживает data-message-layout и data-bubble-tail', () => {
    expect(read(join(DESKTOP, 'index.html'))).toContain('messageLayout:');
    const virt = read(join(SRC, 'components', 'feed', 'useFeedVirtualizer.ts'));
    expect(virt).toContain("'data-message-layout'");
    expect(virt).toContain("'data-bubble-tail'");
  });

  it('useMessageLayout реактивно переключает compact_slack <-> card_top и MessageBubble переносит <time>', async () => {
    function LayoutProbe() {
      const mode = useMessageLayout();
      return (
        <>
          <span data-testid="layout-mode">{mode}</span>
          <MessageBubble
            message={{
              id: 'm-1',
              user_id: 'u-1',
              author: 'Виталий',
              text: 'Привет',
              ts: 1733229240000,
              webhook: undefined,
            }}
          />
          <MessageBubble
            message={{
              id: 'm-bot',
              author: 'AlertBot',
              text: 'CPU high',
              ts: 1733229240000,
              webhook: { from_webhook: true, is_bot: true, override_username: 'AlertBot' },
            }}
          />
        </>
      );
    }

    document.documentElement.dataset.messageLayout = 'compact_slack';
    const { container } = render(<LayoutProbe />);
    expect(screen.getByTestId('layout-mode').textContent).toBe('compact_slack');
    expect(container.querySelector('.message-ident time.msg-time--inline')).not.toBeNull();
    expect(container.querySelector('[data-testid="message-footer"] time')).toBeNull();
    expect(container.querySelector('[data-testid="bot-header"]')?.getAttribute('data-compact')).toBe('true');
    expect(container.querySelector('.avatar--24')).not.toBeNull();

    act(() => {
      document.documentElement.dataset.messageLayout = 'card_top';
    });
    await waitFor(() => expect(screen.getByTestId('layout-mode').textContent).toBe('card_top'));
    expect(container.querySelector('.message-ident time.msg-time--inline')).toBeNull();
    expect(container.querySelector('[data-testid="message-footer"] time')).not.toBeNull();
    expect(container.querySelector('[data-testid="bot-header"]')?.getAttribute('data-compact')).toBeNull();
    expect(container.querySelector('.avatar--32')).not.toBeNull();
  });
});

describe('REQ-10: parseNavigateChannelEvent и анти-гонка useThreadSession', () => {
  it('parseNavigateChannelEvent валидирует channel_id и опциональный post_id', () => {
    expect(parseNavigateChannelEvent({ type: 'ui.navigate_channel', channel_id: 'ch-1', post_id: 'p-9' }))
      .toEqual({ channelId: 'ch-1', postId: 'p-9' });
    expect(parseNavigateChannelEvent({ click: { channel_id: 'ch-2', post_id: 'p-3' } }))
      .toEqual({ channelId: 'ch-2', postId: 'p-3' });
    expect(parseNavigateChannelEvent({ channel_id: 'ch-1' })).toEqual({ channelId: 'ch-1', postId: null });
    expect(parseNavigateChannelEvent({ channel_id: 'ch-1', post_id: 'bad id!' })).toEqual({ channelId: 'ch-1', postId: null });
    expect(parseNavigateChannelEvent({ channel_id: '../bad' })).toBeNull();
    expect(parseNavigateChannelEvent(null)).toBeNull();
  });

  it('ui.navigate_thread пинит тред от перезаписи фоновым inbox; ручной setTab снимает пин; ui.navigate_channel вызывает коллбек', async () => {
    const listeners: Array<(ev: CoreEvent) => void> = [];
    const onNavigateChannel = vi.fn();
    const onExternalNavigateThread = vi.fn();
    window.mmApi = {
      request: vi.fn(async (path: string) => {
        if (path.startsWith('/inbox')) {
          return { threads: [{ id: 'th-default', title: 'Обычный тред' }], total: 1, has_more: false, generated_at: 1 };
        }
        if (path.startsWith('/threads/')) {
          const id = path.split('/')[2].split('?')[0];
          return { id, messages: [], passport: null };
        }
        if (path === '/notifications') return { notifications: [] };
        if (path === '/me') return { username: 'me' };
        return {};
      }) as MmBridge['request'],
      status: async () => ({ state: 'ready', port: 3100, pid: 1, dataDir: '/tmp', restarts: 0 }),
      onEvent: (cb) => { listeners.push(cb); return () => {}; },
    };

    let sessionApi!: ReturnType<typeof useThreadSession>;
    function SessionProbe() {
      sessionApi = useThreadSession(undefined, { onNavigateChannel, onExternalNavigateThread });
      return (
        <div>
          <span data-testid="sel-id">{sessionApi.selectedId ?? ''}</span>
          <span data-testid="sel-tab">{sessionApi.tab}</span>
          <span data-testid="sel-post">{sessionApi.targetMessageId ?? ''}</span>
        </div>
      );
    }

    render(<SessionProbe />);
    await waitFor(() => expect(screen.getByTestId('sel-id').textContent).toBe('th-default'));

    // Событие из тоста открывает тред th-from-toast, которого нет в ответе /inbox
    act(() => {
      for (const fn of listeners) fn({ type: 'ui.navigate_thread', thread_id: 'th-from-toast', post_id: 'p-77' });
    });
    await waitFor(() => {
      expect(screen.getByTestId('sel-id').textContent).toBe('th-from-toast');
      expect(screen.getByTestId('sel-tab').textContent).toBe('threads');
      expect(screen.getByTestId('sel-post').textContent).toBe('p-77');
    });
    expect(onExternalNavigateThread).toHaveBeenCalledTimes(1);

    // Фоновый перезапрос inbox (без th-from-toast) НЕ сбрасывает selectedId на th-default
    act(() => { sessionApi.reload(); });
    await waitFor(() => expect(screen.getByTestId('sel-id').textContent).toBe('th-from-toast'));

    // Ручная смена вкладки сбрасывает пин -> выбирается th-default из списка
    act(() => { sessionApi.setTab('active'); });
    await waitFor(() => expect(screen.getByTestId('sel-id').textContent).toBe('th-default'));

    // ui.navigate_channel вызывает коллбек с (channelId, postId)
    act(() => {
      for (const fn of listeners) fn({ type: 'ui.navigate_channel', channel_id: 'ch-ops', post_id: 'p-88' });
    });
    expect(onNavigateChannel).toHaveBeenCalledWith('ch-ops', 'p-88');
  });
});
