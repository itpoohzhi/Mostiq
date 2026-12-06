// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtendedPassport } from '../api';
import type { ThreadMessage } from '../api/types';
import { MessageBubble } from '../components/feed/MessageBubble';
import { LlmTokenContext } from '../components/settings/LlmTokenModal';
import ThreadHeader from '../components/ThreadHeader';
import { TopBar } from '../components/TopBar';
import { useUiSettings } from '../hooks/useUiSettings';

const src = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

function WallpaperHarness() {
  const { appearance } = useUiSettings(false);
  return <span data-testid="wp">{appearance.wallpaper_mode}</span>;
}

const post = (over: Partial<ThreadMessage> = {}): ThreadMessage => ({
  id: 'p1', user_id: 'u1', author: 'alice', text: 'Привет', ts: 1_700_000_000_000, root_id: 'p1', ...over,
} as ThreadMessage);

describe('UX v15 wave 3: audit fixes', () => {
  beforeEach(() => {
    const mem = new Map<string, string>();
    const memStorage = {
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, String(v)); },
      removeItem: (k: string) => { mem.delete(k); },
      clear: () => { mem.clear(); },
      key: (i: number) => Array.from(mem.keys())[i] ?? null,
      get length() { return mem.size; },
    };
    Object.defineProperty(window, 'localStorage', { configurable: true, writable: true, value: memStorage });
    window.localStorage.clear();
    window.mmApi = { request: vi.fn(() => new Promise(() => {})), onEvent: () => () => {} } as never;
    for (const a of Array.from(document.documentElement.attributes)) if (a.name.startsWith('data-')) document.documentElement.removeAttribute(a.name);
  });
  afterEach(() => cleanup());

  it('useUiSettings сохраняет wallpaper_mode из кэша и выставляет data-wallpaper', () => {
    window.localStorage.setItem('mostiq_appearance', JSON.stringify({
      schema_version: 2, theme: 'mattermost-denim', appearance: { wallpaper_mode: 'sage' },
    }));
    render(<WallpaperHarness />);
    expect(screen.getByTestId('wp').textContent).toBe('sage');
    expect(document.documentElement.dataset.wallpaper).toBe('sage');
  });

  it('useUiSettings откатывается к обоям пресета при неизвестном wallpaper_mode', () => {
    window.localStorage.setItem('mostiq_appearance', JSON.stringify({
      schema_version: 2, theme: 'mattermost-denim', appearance: { wallpaper_mode: 'neon' },
    }));
    render(<WallpaperHarness />);
    expect(document.documentElement.dataset.wallpaper).toBe('gray');
  });

  it('TopBar: 0 <button> при LLM_TOKEN_MISSING, токен-кнопка — role=button, статус не «offline» до /presence/me', () => {
    const open = vi.fn();
    const { container } = render(
      <LlmTokenContext.Provider value={open}>
        <TopBar
          llmAvailable={false} llmStatusReason="LLM_TOKEN_MISSING" meName="alice" mmUrl="https://mm.example"
          status={{ state: 'ready', port: 1, pid: 1, dataDir: '/tmp/x', restarts: 0 }}
        />
      </LlmTokenContext.Provider>,
    );
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
    const tokenBtn = container.querySelector('.topbar-llm-token-btn') as HTMLElement;
    expect(tokenBtn.getAttribute('role')).toBe('button');
    fireEvent.click(tokenBtn);
    fireEvent.keyDown(tokenBtn, { key: 'Enter' });
    expect(open).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('status-menu-summary').getAttribute('title')).toContain('Статус загружается');
    expect(src('components/TopBar.tsx')).not.toMatch(/useState<PresenceStatus[^>]*>\('offline'\)/);
  });

  it('MessageBubble (общая лента): «Открыть в канале» без ответов и «Открыть тред / ответы (N)» с ответами', () => {
    const badge = { label: 'dev', channelId: 'c1' };
    const onOpenThread = vi.fn();
    const { rerender } = render(<MessageBubble message={post({ reply_count: 0 })} channelFeed channelBadge={badge} onOpenThread={onOpenThread} />);
    const link = screen.getByText('Открыть в канале');
    expect(link.className).toContain('global-feed-open-link');
    rerender(<MessageBubble message={post({ reply_count: 3 })} channelFeed channelBadge={badge} onOpenThread={onOpenThread} />);
    expect(screen.queryByText('Открыть в канале')).toBeNull();
    expect(screen.getByText('Открыть тред / ответы (3)')).toBeTruthy();
  });

  it('MessageBubble рендерит переданный replyQuote', () => {
    render(<MessageBubble message={post({ id: 'p2', root_id: 'p1' })} replyQuote={{ targetId: 'p1', author: 'Bob Builder', excerpt: 'исходный текст', missing: false }} />);
    expect(screen.getByText('исходный текст')).toBeTruthy();
  });

  it('GlobalFeedView/ChannelFeedPanel/ThreadOrContext: replyQuote и автор бота через resolveBotIdentity', () => {
    expect(src('components/feed/GlobalFeedView.tsx')).toMatch(/replyQuote=\{extractReplyQuote\(/);
    for (const file of ['components/feed/GlobalFeedView.tsx', 'components/ChannelFeedPanel.tsx', 'components/feed/ThreadOrContext.tsx']) {
      expect(src(file)).toContain('resolveBotIdentity');
    }
    expect(src('styles/global-feed.css')).toMatch(/button\.global-feed-channel\s*\{[^}]*background:\s*transparent/);
  });

  it('ThreadHeader передаёт peer_name в displayThreadTitle для личной переписки', () => {
    const passport = { thread_id: 't1', title: '', title_locked: 0, is_dm: true, status: 'answered', channel_id: 'c1' } as unknown as ExtendedPassport;
    render(<ThreadHeader passport={passport} onOpenPassport={() => {}} peerName="Иван Петров" />);
    expect(screen.getByTestId('thread-header-title').textContent).toContain('Иван Петров');
  });

  it('ThreadHeader передаёт peer_name в displayThreadTitle, а overview в Паспорте неинтерактивен', () => {
    expect(src('components/ThreadHeader.tsx')).toMatch(/displayThreadTitle\(\{[^}]*peer_name:/);
    const meta = src('components/PassportMetaSection.tsx');
    expect(meta).toMatch(/id:\s*'overview'[^}]*interactive:\s*false/);
    expect(meta).toContain('<PassportLinksText');
    expect(src('components/PassportPanel.tsx')).toContain('PassportEssenceRows');
  });

  it('.thread-header-place-btn — чистый текст без рамки-пилюли', () => {
    const rule = /\.thread-header-place-btn\s*\{([^}]*)\}/.exec(src('styles/bubbles.css'))?.[1] ?? '';
    expect(rule).toMatch(/border:\s*0/);
    expect(rule).toMatch(/background:\s*transparent/);
    expect(rule).not.toMatch(/radius-pill/);
  });
});
