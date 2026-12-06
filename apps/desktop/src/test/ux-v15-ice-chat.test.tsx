// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MmBridge, RequestOptions } from '../api/types';
import ThreadChatSteps from '../components/chat/ThreadChatSteps';
import SidePanel from '../components/SidePanel';
import ThreadChatPanel from '../components/ThreadChatPanel';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeSession(scope_id = 'th-1') {
  return {
    session_id: `chat_thread_${scope_id}`,
    scope_kind: 'thread' as const,
    scope_id,
    channel_id: 'ch-1',
    generation: 1,
    compacted_through_seq: 0,
    summary_text: '',
    created_at: 1,
    updated_at: 1,
  };
}

function installBridge(handler: (path: string, init?: RequestOptions) => unknown) {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const bridge: MmBridge = {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      calls.push({ path, method: init?.method ?? 'GET', body: init?.body });
      return handler(path, init) as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 }; },
    onEvent() { return () => {}; },
  };
  window.mmApi = bridge;
  return calls;
}

afterEach(() => {
  cleanup();
  delete window.mmApi;
  delete window.mostiq;
  window.localStorage?.clear();
  vi.restoreAllMocks();
});

describe('UX-v15 Wave 2: Antigravity Ice LLM Chat', () => {
  it('пинит композер к низу в tab-mode, переключает лёд и отправляет по Enter (не Shift+Enter)', async () => {
    const calls = installBridge((path, init) => {
      if (path.startsWith('/chat/sessions/thread/th-1') && !init?.method) {
        return { session: makeSession('th-1'), summary_text: '', messages: [] };
      }
      if (path.endsWith('/messages?async=1') && init?.method === 'POST') {
        const body = init.body as { text: string };
        return {
          session: makeSession('th-1'),
          user_message: { id: 1, session_id: 's', generation: 1, seq: 1, role: 'user', content: body.text, created_at: 2 },
        };
      }
      return {};
    });

    const { container } = render(
      <SidePanel
        activeTab="chat" onTabChange={vi.fn()} passport={null} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId="th-1"
        theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable
      />,
    );

    const body = container.querySelector('.side-panel-body');
    const panel = screen.getByTestId('thread-chat-panel');
    const messages = screen.getByTestId('chat-messages');
    const dock = container.querySelector('.ice-composer-dock');
    expect(body?.classList.contains('is-chat-tab')).toBe(true);
    expect(panel.classList.contains('is-tab-mode')).toBe(true);
    expect(dock).toBeTruthy();
    expect(messages.contains(dock)).toBe(false);

    expect(container.querySelector('.ice-composer__rim')).toBeTruthy();
    const toggle = screen.getByTestId('ice-toggle-btn');
    expect(toggle.textContent).toContain('Скрыть лёд');
    fireEvent.click(toggle);
    expect(container.querySelector('.ice-composer__rim')).toBeNull();
    expect(container.querySelector('.ice-composer')?.classList.contains('is-ice-hidden')).toBe(true);
    expect(toggle.textContent).toBe('Лёд');
    fireEvent.click(toggle);
    expect(container.querySelector('.ice-composer__rim')).toBeTruthy();

    const input = screen.getByTestId('chat-input');
    fireEvent.change(input, { target: { value: 'Строка 1' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(calls.some((c) => c.path.endsWith('/messages?async=1'))).toBe(false);

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/messages?async=1'))).toBe(true));
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });

  it('выбирает модель через fetchLlmModels -> updateLlmSettings и устойчив к сбою загрузки моделей', async () => {
    const calls = installBridge((path, init) => {
      if (path === '/settings/llm/models') {
        return { ok: true, models: [{ id: 'org/kimi-k2', name: 'Kimi K2' }, { id: 'org/gigachat-4', name: 'GigaChat 4' }], default_model: 'org/kimi-k2' };
      }
      if (path === '/settings/llm' && (!init?.method || init.method === 'GET')) {
        return { settings: { model: 'org/kimi-k2' }, has_token: true };
      }
      if (path === '/settings/llm' && init?.method === 'PATCH') {
        return { settings: { model: (init.body as { model: string }).model }, has_token: true };
      }
      if (path.startsWith('/chat/sessions/')) return { session: makeSession('th-2'), messages: [] };
      return {};
    });

    const view = render(<ThreadChatPanel scopeKind="thread" scopeId="th-2" defaultOpen llmAvailable />);
    await waitFor(() => expect(screen.getByTestId('chat-model-selector').textContent).toContain('Kimi K2'));
    fireEvent.click(screen.getByTestId('chat-model-selector'));
    fireEvent.click(await screen.findByTestId('chat-model-option-org/gigachat-4'));
    await waitFor(() => expect(calls.some((c) => c.path === '/settings/llm' && c.method === 'PATCH' && (c.body as { model?: string }).model === 'org/gigachat-4')).toBe(true));
    expect(screen.getByTestId('chat-model-selector').textContent).toContain('GigaChat 4');
    view.unmount();

    installBridge((path) => {
      if (path === '/settings/llm/models') return Promise.reject(new Error('network down'));
      return { session: makeSession('th-3'), messages: [] };
    });
    render(<ThreadChatPanel scopeKind="thread" scopeId="th-3" defaultOpen llmAvailable />);
    await waitFor(() => expect(screen.getByTestId('chat-messages')).toBeTruthy());
    expect((screen.getByTestId('chat-model-selector') as HTMLButtonElement).disabled).toBe(true);
  });

  it('рендерит Markdown, блок кода с копированием, thread_id/permalink и чипы быстрого старта', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    window.mostiq = { openExternalSafe: vi.fn().mockResolvedValue({ ok: true }) };
    const onSelectThread = vi.fn();
    let msgIdx = 0;

    const calls = installBridge((path, init) => {
      if (path.startsWith('/chat/sessions/thread/th-5') && !init?.method) {
        return {
          session: makeSession('th-5'),
          messages: msgIdx === 0 ? [] : [
            { id: 1, session_id: 's', generation: 1, seq: 1, role: 'user', content: 'Кратко суть треда', created_at: 1 },
            {
              id: 2, session_id: 's', generation: 1, seq: 2, role: 'assistant', created_at: 2,
              content: '### Итоги\n- Пункт **важный** thread_id: th-99 и https://mm.example.com/pl/p99\n```ts\nconst x = 1;\n```',
            },
          ],
        };
      }
      if (path.endsWith('/messages?async=1') && init?.method === 'POST') {
        msgIdx = 1;
        return { session: makeSession('th-5'), user_message: { id: 1, session_id: 's', generation: 1, seq: 1, role: 'user', content: 'Кратко суть треда', created_at: 1 } };
      }
      return {};
    });

    const { container } = render(<ThreadChatPanel scopeKind="thread" scopeId="th-5" defaultOpen onSelectThread={onSelectThread} />);
    await waitFor(() => expect(screen.getByTestId('chat-quick-prompts')).toBeTruthy());
    for (const label of ['Кратко суть треда', 'Задачи и ответственные', 'Черновик ответа']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Кратко суть треда' }));
    await waitFor(() => expect(screen.getByTestId('chat-msg-assistant')).toBeTruthy());
    expect(container.querySelector('.md-heading')?.textContent).toBe('Итоги');
    expect(container.querySelector('.md-list strong')?.textContent).toBe('важный');
    expect(container.querySelector('pre.msg-code code')?.textContent).toBe('const x = 1;');

    fireEvent.click(screen.getByTestId('chat-thread-link'));
    expect(onSelectThread).toHaveBeenCalledWith('th-99');
    fireEvent.click(screen.getByTestId('chat-permalink'));
    await waitFor(() => expect(window.mostiq?.openExternalSafe).toHaveBeenCalledWith('https://mm.example.com/pl/p99'));

    fireEvent.click(screen.getByTestId('chat-msg-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('### Итоги')));

    fireEvent.click(screen.getByTestId('ice-actions-btn'));
    fireEvent.click(await screen.findByTestId('ice-action-compact'));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/compact'))).toBe(true));
  });

  it('ThreadChatSteps читает step.name/step.content и показывает chat-thinking; статические гейты чисты', () => {
    render(
      <ThreadChatSteps
        running
        steps={[{ type: 'tool_call', name: 'search_threads', args: { q: 'релиз' }, content: { count: 4 } }]}
      />,
    );
    expect(screen.getByTestId('chat-thinking').textContent).toContain('Думает');
    fireEvent.click(screen.getByRole('button', { name: /Показать ходы/ }));
    expect(screen.getByTestId('chat-steps').textContent).toContain('search_threads');
    expect(screen.getByTestId('chat-steps').textContent).toContain('count');

    const caps: Array<[string, number]> = [
      ['components/SidePanel.tsx', 300],
      ['components/ThreadChatPanel.tsx', 300],
      ['components/chat/ThreadChatSteps.tsx', 300],
      ['components/chat/IceChatComposer.tsx', 200],
      ['components/chat/ChatMessageItem.tsx', 180],
      ['styles/agent-chat.css', 260],
      ['test/ux-v15-ice-chat.test.tsx', 240],
    ];
    for (const [rel, maxLoc] of caps) {
      const src = readFileSync(resolve(SRC_DIR, rel), 'utf8');
      const loc = src.replace(/\n$/, '').split('\n').length;
      expect(loc, `${rel} LOC`).toBeLessThanOrEqual(maxLoc);
      if (rel !== 'test/ux-v15-ice-chat.test.tsx') {
        expect(src, `${rel} raw colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
      }
      if (rel.endsWith('.css')) {
        expect(src).not.toContain('[data-color-scheme');
      }
    }
  });
});
