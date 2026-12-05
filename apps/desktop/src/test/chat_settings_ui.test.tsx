// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExtendedPassport, MmBridge, RequestOptions } from '../api';
import SettingsPanel from '../components/SettingsPanel';
import SidePanel from '../components/SidePanel';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORIG_INNER_HEIGHT = window.innerHeight;

function setInnerHeight(value: number) {
  Object.defineProperty(window, 'innerHeight', { value, configurable: true, writable: true });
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

const THREAD_PASSPORT: ExtendedPassport = {
  thread_id: 'th-10', title: 'Релиз 2.0', title_locked: 0, title_source: 'auto',
  gist: 'Сводка треда', pains: ['Блокер'], status: 'needs_reply',
  channel_id: 'ch-10', channel_name: 'sdk-dev', is_dm: false,
};

const DM_PASSPORT: ExtendedPassport = {
  thread_id: 'th-dm-1', title: 'Анна', title_locked: 0, title_source: 'auto',
  gist: 'Личный диалог', pains: [], status: 'active',
  channel_id: 'dm-42', channel_name: 'anna', is_dm: true,
};

afterEach(() => {
  delete window.mmApi;
  delete window.mostiq;
  setInnerHeight(ORIG_INNER_HEIGHT);
  vi.restoreAllMocks();
});

describe('W19: SidePanel + ThreadChatPanel sibling', () => {
  it('рендерит ThreadChatPanel sibling под PassportPanel для thread и DM и пробрасывает llm/onOpenThread/onNotice', async () => {
    setInnerHeight(800);
    window.mostiq = { openExternalSafe: vi.fn().mockResolvedValue({ ok: false }) };
    const onOpenThread = vi.fn();
    const onNotice = vi.fn();
    const calls = installBridge((path) => {
      if (path.startsWith('/chat/sessions/thread/th-10')) {
        return {
          session: { session_id: 's-th', scope_kind: 'thread', scope_id: 'th-10', channel_id: 'ch-10', generation: 1, compacted_through_seq: 0, summary_text: '', created_at: 1, updated_at: 1 },
          summary_text: '',
          messages: [{ id: 1, session_id: 's-th', generation: 1, seq: 1, role: 'assistant', content: 'См. thread_id: th-77 и https://mm.example.test/pl/1', created_at: 2 }],
        };
      }
      if (path.startsWith('/chat/sessions/dm/dm-42')) {
        return {
          session: { session_id: 's-dm', scope_kind: 'dm', scope_id: 'dm-42', channel_id: 'dm-42', generation: 1, compacted_through_seq: 0, summary_text: '', created_at: 1, updated_at: 1 },
          summary_text: '',
          messages: [{ id: 2, session_id: 's-dm', generation: 1, seq: 1, role: 'assistant', content: 'Ответ в ЛС', created_at: 3 }],
        };
      }
      return {};
    });

    const view = render(
      <SidePanel
        activeTab="passport" onTabChange={vi.fn()} passport={THREAD_PASSPORT} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} onOpenThread={onOpenThread} onNotice={onNotice}
        threadId="th-10" theme="mattermost-denim" onThemeChange={vi.fn()}
        llmAvailable={false} llmStatusReason="LLM_DISABLED"
      />,
    );

    const passportEl = screen.getByTestId('passport-panel');
    const chatEl = screen.getByTestId('thread-chat-panel');
    expect(passportEl.parentElement).toBe(chatEl.parentElement);
    expect(passportEl.compareDocumentPosition(chatEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chatEl.getAttribute('data-llm-available')).toBe('false');
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по треду');
    expect(screen.getByTestId('chat-llm-hint').textContent).toContain('LLM отключён в настройках');
    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('th-77'));
    expect(calls.some((c) => c.path === '/chat/sessions/thread/th-10?channel_id=ch-10')).toBe(true);

    fireEvent.click(screen.getByTestId('chat-thread-link'));
    expect(onOpenThread).toHaveBeenCalledWith('th-77');
    fireEvent.click(screen.getByTestId('chat-permalink'));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('Не удалось открыть ссылку безопасно'));

    view.rerender(
      <SidePanel
        activeTab="passport" onTabChange={vi.fn()} passport={DM_PASSPORT} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} onOpenThread={onOpenThread} onNotice={onNotice}
        threadId="th-dm-1" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable
      />,
    );
    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('Ответ в ЛС'));
    expect(calls.some((c) => c.path === '/chat/sessions/dm/dm-42?channel_id=dm-42')).toBe(true);
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по диалогу');
    expect(view.container.querySelectorAll('button button').length).toBe(0);
  });
});

describe('W19: SettingsPanel — Indexer (default ON) и Agent Home / AGENTS.md', () => {
  it('рендерит фоновую индексацию default ON, управляет запуском/остановкой/оптимизацией и редактирует AGENTS.md с защитой от 409', async () => {
    let indexerRev = 1;
    let indexerEnabled = true;
    let homeRev = 2;
    let homeDir = '/workspace/agent';
    let agentsSha = 'sha-v1';
    let agentsText = '# Правила v1';
    let conflictOnce = true;

    const calls = installBridge((path, init) => {
      const method = init?.method ?? 'GET';
      if (path === '/settings/llm') return { settings: { base_url: 'https://llm.test', model: 'm1' }, has_token: true };
      if (path === '/settings/llm/models') return { ok: true, models: [{ id: 'm1' }], llm_available: true };
      if (path === '/settings/notifications') return { silent_toasts: true };
      if (path === '/mm/session') return { mm_url: 'https://mm.test', has_session: true, status: 'connected' };
      if (path === '/mute-rules') return { rules: [] };
      if (path === '/settings/indexer' && method === 'GET') return { enabled: indexerEnabled, revision: indexerRev };
      if (path === '/settings/indexer' && method === 'PUT') {
        const b = init?.body as { enabled: boolean; expected_revision?: number };
        indexerEnabled = b.enabled; indexerRev += 1;
        return { enabled: indexerEnabled, revision: indexerRev, status: { enabled: indexerEnabled, phase: 'paused', worker_rss_bytes: 52428800, pages: 4, backlog_channels: 2, last_checkpoint_at: 1, last_error_code: '' } };
      }
      if (path === '/indexer/status') return { enabled: indexerEnabled, phase: 'idle', worker_rss_bytes: 41943040, pages: 3, backlog_channels: 5, last_checkpoint_at: 1, last_error_code: '' };
      if (path === '/indexer/run' && method === 'POST') return { pages: 7, status: { enabled: true, phase: 'running', worker_rss_bytes: 62914560, pages: 7, backlog_channels: 1, last_checkpoint_at: 2, last_error_code: '' } };
      if (path === '/indexer/stop' && method === 'POST') return { ok: true, status: { enabled: false, phase: 'stopped', worker_rss_bytes: 0, pages: 7, backlog_channels: 1, last_checkpoint_at: 2, last_error_code: '' } };
      if (path === '/indexer/maintenance' && method === 'POST') return { ran: true, fts_merged: true, pragma_optimized: true, wal_checkpointed: true, opt_duration_ms: 18, auto_disabled: false, skipped_reason: null };
      if (path === '/settings/agent-home' && method === 'GET') return { agent_home_dir: homeDir, security_revision: homeRev, agents_meta: { exists: true, path: `${homeDir}/AGENTS.md`, sha256: agentsSha, size_bytes: 12, truncated: false } };
      if (path === '/settings/agent-home' && method === 'PUT') {
        const b = init?.body as { agent_home_dir: string; expected_revision?: number };
        homeDir = b.agent_home_dir; homeRev += 1;
        return { agent_home_dir: homeDir, security_revision: homeRev, agents_meta: { exists: true, path: `${homeDir}/AGENTS.md`, sha256: agentsSha, size_bytes: 12, truncated: false } };
      }
      if (path === '/agent-home/AGENTS.md' && method === 'GET') return { exists: true, home_dir: homeDir, path: `${homeDir}/AGENTS.md`, sha256: agentsSha, content: agentsText, excerpt: agentsText, size_bytes: agentsText.length, truncated: false };
      if (path === '/agent-home/AGENTS.md' && method === 'PUT') {
        const b = init?.body as { content: string; base_sha256: string | null };
        if (conflictOnce) {
          conflictOnce = false;
          agentsSha = 'sha-v2'; agentsText = '# Внешняя правка v2';
          throw Object.assign(new Error('Core 409: AGENTS_CONFLICT'), { status: 409 });
        }
        expect(b.base_sha256).toBe('sha-v2');
        agentsSha = 'sha-v3'; agentsText = b.content;
        return { exists: true, home_dir: homeDir, path: `${homeDir}/AGENTS.md`, sha256: agentsSha, content: agentsText, excerpt: agentsText, size_bytes: agentsText.length, truncated: false };
      }
      return {};
    });

    const { container } = render(<SettingsPanel threadId="th-10" channelId="ch-10" channelName="sdk-dev" />);
    expect(screen.getByTestId('indexer-accordion-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('agent-home-accordion-toggle').getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(screen.getByTestId('indexer-accordion-toggle'));
    const checkbox = screen.getByTestId('indexer-enabled-checkbox') as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    await waitFor(() => expect(screen.getByTestId('indexer-status').textContent).toContain('RSS: 40.0 МБ'));
    expect(screen.getByTestId('indexer-status').textContent).toContain('Бэклог: 5');

    fireEvent.click(checkbox);
    await waitFor(() => expect(checkbox.checked).toBe(false));
    expect(calls.find((c) => c.path === '/settings/indexer' && c.method === 'PUT')?.body).toEqual({ enabled: false, expected_revision: 1 });

    fireEvent.click(screen.getByTestId('indexer-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-indexer-run'));
    await waitFor(() => expect(screen.getByTestId('indexer-status').textContent).toContain('running'));
    fireEvent.click(screen.getByTestId('indexer-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-indexer-stop'));
    await waitFor(() => expect(screen.getByTestId('indexer-status').textContent).toContain('stopped'));
    fireEvent.click(screen.getByTestId('indexer-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-indexer-maintain'));
    await waitFor(() => expect(screen.getByTestId('indexer-msg').textContent).toContain('Оптимизация завершена'));

    fireEvent.click(screen.getByTestId('agent-home-accordion-toggle'));
    await waitFor(() => expect((screen.getByTestId('agent-home-input') as HTMLInputElement).value).toBe('/workspace/agent'));
    await waitFor(() => expect((screen.getByTestId('agents-md-editor') as HTMLTextAreaElement).value).toBe('# Правила v1'));

    fireEvent.change(screen.getByTestId('agent-home-input'), { target: { value: '/workspace/agent-2' } });
    fireEvent.click(screen.getByTestId('agent-home-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-agent-home-save'));
    await waitFor(() => expect(screen.getByTestId('agent-home-msg').textContent).toContain('Каталог агента сохранён'));
    expect(calls.find((c) => c.path === '/settings/agent-home' && c.method === 'PUT')?.body).toEqual({ agent_home_dir: '/workspace/agent-2', expected_revision: 2 });

    fireEvent.change(screen.getByTestId('agents-md-editor'), { target: { value: '# Мои правила' } });
    fireEvent.click(screen.getByTestId('agent-home-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-agents-md-save'));
    await waitFor(() => expect(screen.getByTestId('agent-home-error').textContent).toContain('409'));
    expect((screen.getByTestId('agents-md-editor') as HTMLTextAreaElement).value).toBe('# Мои правила');
    expect(calls.find((c) => c.path === '/agent-home/AGENTS.md' && c.method === 'PUT')?.body).toEqual({ content: '# Мои правила', base_sha256: 'sha-v1' });

    fireEvent.click(screen.getByTestId('agent-home-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-agents-md-reload'));
    await waitFor(() => expect((screen.getByTestId('agents-md-editor') as HTMLTextAreaElement).value).toBe('# Внешняя правка v2'));
    fireEvent.change(screen.getByTestId('agents-md-editor'), { target: { value: '# Слитые правила' } });
    fireEvent.click(screen.getByTestId('agent-home-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-agents-md-save'));
    await waitFor(() => expect(screen.getByTestId('agent-home-msg').textContent).toContain('AGENTS.md сохранён'));

    expect(container.querySelectorAll('button button').length).toBe(0);
    for (const rel of ['components/SidePanel.tsx', 'components/SettingsPanel.tsx', 'components/settings/IndexerAndHomeSettings.tsx']) {
      expect(readFileSync(resolve(SRC_DIR, rel), 'utf8')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
  });
});
