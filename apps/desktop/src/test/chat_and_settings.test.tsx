// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearChatSession, compactChatSession, fetchAgentHomeSettings, fetchAgentsFile,
  fetchChannelDiagnostics, fetchChatSession, fetchIndexerSettings, fetchIndexerStatus,
  fetchThreadDiagnostics, refreshCrtProjection, saveAgentsFile, sendChatMessage,
  triggerIndexerMaintenance, triggerIndexerRun, triggerIndexerStop,
  updateAgentHomeSettings, updateIndexerSettings,
  type ChatMessage, type ChatSession,
} from '../api/batch2';
import type { MmBridge, RequestOptions } from '../api/types';
import ThreadChatPanel from '../components/ThreadChatPanel';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORIG_INNER_HEIGHT = window.innerHeight;

function setInnerHeight(value: number) {
  Object.defineProperty(window, 'innerHeight', { value, configurable: true, writable: true });
}

function makeSession(scope_kind: 'thread' | 'dm', scope_id: string, summary_text = '', generation = 1): ChatSession {
  return {
    session_id: `chat_${scope_kind}_${scope_id}`,
    scope_kind,
    scope_id,
    channel_id: scope_kind === 'dm' ? scope_id : 'ch-1',
    generation,
    compacted_through_seq: summary_text ? 2 : 0,
    summary_text,
    created_at: 1700000000000,
    updated_at: 1700000000000,
  };
}

function makeMsg(id: number, seq: number, role: 'user' | 'assistant', content: string, generation = 1): ChatMessage {
  return { id, session_id: 'chat_1', generation, seq, role, content, created_at: 1700000000000 + seq };
}

function installBridge(handler: (path: string, init?: RequestOptions) => unknown) {
  const calls: Array<{ path: string; init?: RequestOptions }> = [];
  const bridge: MmBridge = {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      calls.push({ path, init });
      return handler(path, init) as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
    onEvent() { return () => {}; },
  };
  window.mmApi = bridge;
  return calls;
}

afterEach(() => {
  delete window.mmApi;
  delete window.mostiq;
  setInnerHeight(ORIG_INNER_HEIGHT);
  vi.restoreAllMocks();
});

describe('W18: typed-клиенты apps/desktop/src/api/batch2.ts', () => {
  it('вызывает все 17 batch2 эндпоинтов с корректными методами и payload', async () => {
    const calls = installBridge(() => ({ ok: true }));
    await fetchThreadDiagnostics('th/1');
    await fetchChannelDiagnostics('ch/1');
    await fetchIndexerStatus();
    await triggerIndexerRun();
    await triggerIndexerStop();
    await triggerIndexerMaintenance();
    await fetchIndexerSettings();
    await updateIndexerSettings({ enabled: false, expected_revision: 2 });
    await fetchAgentHomeSettings();
    await updateAgentHomeSettings({ agent_home_dir: '/tmp/agent', expected_revision: 1 });
    await fetchAgentsFile();
    await saveAgentsFile({ content: '# Rules', base_sha256: 'abc' });
    await fetchChatSession('thread', 'th-1', { channel_id: 'ch-1', limit: 50 });
    await sendChatMessage('dm', 'dm-1', { text: 'Привет', expected_generation: 1 });
    await clearChatSession('thread', 'th-1');
    await compactChatSession('thread', 'th-1', { expected_generation: 1 });
    await refreshCrtProjection({ team_id: 'team-1' });

    expect(calls.map((c) => `${c.init?.method ?? 'GET'} ${c.path}`)).toEqual([
      'GET /threads/th%2F1/diagnostics',
      'GET /channels/ch%2F1/diagnostics',
      'GET /indexer/status',
      'POST /indexer/run',
      'POST /indexer/stop',
      'POST /indexer/maintenance',
      'GET /settings/indexer',
      'PUT /settings/indexer',
      'GET /settings/agent-home',
      'PUT /settings/agent-home',
      'GET /agent-home/AGENTS.md',
      'PUT /agent-home/AGENTS.md',
      'GET /chat/sessions/thread/th-1?channel_id=ch-1&limit=50',
      'POST /chat/sessions/dm/dm-1/messages',
      'POST /chat/sessions/thread/th-1/clear',
      'POST /chat/sessions/thread/th-1/compact',
      'POST /crt/refresh',
    ]);
    expect(calls[7].init?.body).toEqual({ enabled: false, expected_revision: 2 });
    expect(calls[11].init?.body).toEqual({ content: '# Rules', base_sha256: 'abc' });
    expect(calls[16].init?.body).toEqual({ team_id: 'team-1' });
  });
});

describe('W18: ThreadChatPanel (REQ-05)', () => {
  it('свёрнут при window.innerHeight < 640 и развёрнут при >= 640', async () => {
    installBridge(() => ({ session: makeSession('thread', 'th-1'), messages: [], summary_text: '' }));
    setInnerHeight(580);
    const small = render(<ThreadChatPanel scopeKind="thread" scopeId="th-1" />);
    await waitFor(() => expect(small.getByTestId('chat-messages').textContent).toContain('Сообщений пока нет'));
    const smallToggle = small.getByTestId('thread-chat-toggle');
    expect(smallToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(smallToggle);
    expect(smallToggle.getAttribute('aria-expanded')).toBe('true');
    small.unmount();

    setInnerHeight(800);
    const tall = render(<ThreadChatPanel scopeKind="thread" scopeId="th-1" />);
    await waitFor(() => expect(tall.getByTestId('chat-messages').textContent).toContain('Сообщений пока нет'));
    expect(tall.getByTestId('thread-chat-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(tall.container.querySelectorAll('button button').length).toBe(0);
  });

  it('изолирует историю между thread и dm скоупами', async () => {
    setInnerHeight(800);
    installBridge((path) => {
      if (path.startsWith('/chat/sessions/thread/th-1')) {
        return { session: makeSession('thread', 'th-1'), summary_text: '', messages: [makeMsg(1, 1, 'assistant', 'Ответ в треде th-1')] };
      }
      if (path.startsWith('/chat/sessions/dm/dm-9')) {
        return { session: makeSession('dm', 'dm-9', 'Сводка ЛС'), summary_text: 'Сводка ЛС', messages: [makeMsg(2, 1, 'assistant', 'Ответ в ЛС dm-9')] };
      }
      return { session: makeSession('thread', 'other'), summary_text: '', messages: [] };
    });

    const view = render(<ThreadChatPanel scopeKind="thread" scopeId="th-1" />);
    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('Ответ в треде th-1'));
    expect(screen.queryByTestId('chat-summary')).toBeNull();

    view.rerender(<ThreadChatPanel scopeKind="dm" scopeId="dm-9" />);
    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('Ответ в ЛС dm-9'));
    expect(screen.getByTestId('chat-messages').textContent).not.toContain('Ответ в треде th-1');
    expect(screen.getByTestId('chat-summary').textContent).toContain('Сводка ЛС');
  });

  it('отправляет сообщение, рендерит ссылки thread_id/permalink, компактизирует и очищает сессию', async () => {
    setInnerHeight(800);
    const openExternalSafe = vi.fn().mockResolvedValue({ ok: true });
    window.mostiq = { openExternalSafe };
    const onSelectThread = vi.fn();
    const baseSession = makeSession('thread', 'th-42');

    let sent = false;
    installBridge((path, init) => {
      if (path === '/chat/sessions/thread/th-42' && !init?.method) {
        return { session: baseSession, summary_text: '', messages: sent ? [makeMsg(10, 1, 'user', 'Где сроки?'), makeMsg(11, 2, 'assistant', 'См. thread_id: th-99 и https://mm.example.com/pl/p99')] : [] };
      }
      if (path === '/chat/sessions/thread/th-42/messages?async=1' && init?.method === 'POST') {
        sent = true;
        const body = init.body as { text: string };
        return {
          session: baseSession,
          user_message: makeMsg(10, 1, 'user', body.text),
          assistant_message: makeMsg(11, 2, 'assistant', 'См. thread_id: th-99 и https://mm.example.com/pl/p99'),
        };
      }
      if (path === '/chat/sessions/thread/th-42/compact' && init?.method === 'POST') {
        return { ...makeSession('thread', 'th-42', 'Краткая сводка треда th-42'), compaction_id: 1 };
      }
      if (path === '/chat/sessions/thread/th-42/clear' && init?.method === 'POST') {
        const cleared = makeSession('thread', 'th-42', '', 2);
        return { ...cleared, session: cleared };
      }
      return {};
    });

    const { container } = render(<ThreadChatPanel scopeKind="thread" scopeId="th-42" onSelectThread={onSelectThread} />);
    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('Сообщений пока нет'));

    fireEvent.change(screen.getByTestId('chat-input'), { target: { value: 'Где сроки?' } });
    fireEvent.click(screen.getByTestId('chat-send-btn'));

    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('Где сроки?'));
    expect(screen.getByTestId('chat-messages').textContent).toContain('th-99');

    fireEvent.click(screen.getByTestId('chat-thread-link'));
    expect(onSelectThread).toHaveBeenCalledWith('th-99');
    fireEvent.click(screen.getByTestId('chat-permalink'));
    await waitFor(() => expect(openExternalSafe).toHaveBeenCalledWith('https://mm.example.com/pl/p99'));

    fireEvent.click(screen.getByTestId('thread-chat-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-thread-compact'));
    await waitFor(() => expect(screen.getByTestId('chat-summary').textContent).toContain('Краткая сводка треда th-42'));

    fireEvent.click(screen.getByTestId('thread-chat-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-thread-clear'));
    await waitFor(() => expect(screen.queryByTestId('chat-summary')).toBeNull());
    expect(screen.getByTestId('chat-messages').textContent).toContain('Сообщений пока нет');
    expect(container.querySelectorAll('button button').length).toBe(0);
  });

  it('при !llmAvailable отключает инпут, Компактизацию и Отправить, показывает причину, сохраняет чтение истории и 0 raw hex/rgb', async () => {
    setInnerHeight(800);
    installBridge(() => ({
      session: makeSession('thread', 'th-7'),
      summary_text: 'Сохранённая сводка',
      messages: [makeMsg(1, 1, 'user', 'Старый вопрос'), makeMsg(2, 2, 'assistant', 'Старый ответ')],
    }));

    const { container } = render(
      <ThreadChatPanel scopeKind="thread" scopeId="th-7" llmAvailable={false} llmStatusReason="LLM_DISABLED" />,
    );

    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('Старый ответ'));
    expect(screen.getByTestId('chat-summary').textContent).toContain('Сохранённая сводка');
    expect(screen.getByTestId('thread-chat-panel').getAttribute('data-llm-available')).toBe('false');
    expect(screen.getByTestId('chat-llm-hint').textContent).toContain('LLM отключён в настройках');
    expect((screen.getByTestId('chat-input') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId('chat-send-btn') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('thread-chat-menu'));
    expect((await screen.findByTestId('menu-item-thread-compact')).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('menu-item-thread-clear').getAttribute('aria-disabled')).not.toBe('true');
    expect(container.querySelectorAll('button button').length).toBe(0);

    const src = readFileSync(resolve(SRC_DIR, 'components/ThreadChatPanel.tsx'), 'utf8');
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });
});
