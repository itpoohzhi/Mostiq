// @vitest-environment jsdom
// UX-v20 REQ-03: единая правая панель — компактная «Суть треда» сверху и чат с моделью снизу (без вкладок).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExtendedPassport, MmBridge, RequestOptions } from '../api/types';
import PassportPanel from '../components/PassportPanel';
import SidePanel from '../components/SidePanel';
import ThreadChatPanel from '../components/ThreadChatPanel';
import { LlmTokenContext } from '../components/settings/LlmTokenModal';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BOILERPLATE = 'Обычный тред канала (последнее от Анна)';

const PASSPORT: ExtendedPassport = {
  thread_id: 'th-1', title: 'Сборка падает на линковке', title_locked: 0, title_source: 'auto',
  overview: 'Падает CI https://ci.example.test/job/1', gist: 'Ошибка линковки libfoo после обновления', next_step: 'Откатить libfoo до 1.2',
  tags: ['ссылка', 'GD-DevOps'], points: ['Пункт A'], pains: [], owner: 'Анна', participants: ['Анна', 'Борис'],
  status: 'needs_reply', channel_id: 'ch-1', channel_name: 'GD-DevOps', is_dm: false, enriched_at: null,
};

function installBridge(handler: (path: string) => unknown = () => ({})) {
  const calls: string[] = [];
  const bridge: MmBridge = {
    async request<T>(path: string, _init?: RequestOptions): Promise<T> { calls.push(path); return handler(path) as T; },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 }; },
    onEvent() { return () => {}; },
  };
  window.mmApi = bridge;
  return calls;
}
const session = { session_id: 's1', scope_kind: 'thread' as const, scope_id: 'th-1', channel_id: 'ch-1', generation: 1, compacted_through_seq: 0, summary_text: '', created_at: 1, updated_at: 1 };
const sidePanel = (passport: ExtendedPassport | null, extra: Record<string, unknown> = {}) => (
  <SidePanel passport={passport} enriching={false} onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId="th-1"
    theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable {...extra} />
);

afterEach(() => { cleanup(); delete window.mmApi; vi.restoreAllMocks(); });

describe('UX-v20 SidePanel: паспорт + чат одновременно', () => {
  it('без вкладок: суть сверху, чат снизу с прижатым композером', async () => {
    installBridge((path) => (path.startsWith('/chat/sessions') ? { session, messages: [] } : {}));
    const { container } = render(sidePanel(PASSPORT));
    const side = screen.getByTestId('side-panel');
    expect(within(side).queryAllByRole('tab')).toHaveLength(0);
    expect(container.querySelector('.side-panel-tabs')).toBeNull();
    const passport = within(side).getByTestId('passport-panel');
    const chat = within(side).getByTestId('thread-chat-panel');
    expect(passport.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chat.querySelector('.ice-composer-dock')).toBeTruthy();
    expect(screen.getByTestId('thread-chat-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('thread-chat-toggle').textContent).toBe('▾ Чат с моделью');
    expect(within(side).queryByTestId('chat-scope-label')).toBeNull();
    expect(side.textContent).not.toContain(PASSPORT.title);
    expect(chat.textContent).not.toContain(PASSPORT.title);
    await screen.findByTestId('chat-messages');
  });

  it('без паспорта и треда показывает только чат; сворачивание сути оставляет чат на месте', () => {
    installBridge(() => ({ session, messages: [] }));
    const view = render(sidePanel(null, { threadId: null }));
    expect(screen.queryByTestId('passport-panel')).toBeNull();
    expect(screen.getByTestId('thread-chat-panel')).toBeTruthy();
    view.rerender(sidePanel(PASSPORT));
    expect(screen.getByTestId('passport-overview')).toBeTruthy();
    const toggle = screen.getByTestId('passport-collapse-toggle');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('passport-overview')).toBeNull();
    expect(screen.getByTestId('thread-chat-panel')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.getByTestId('passport-overview')).toBeTruthy();
  });
});

describe('UX-v20 PassportPanel: компактная суть', () => {
  it('показывает 3 строки без заголовка, #места, #тегов, участников и шаблонов', () => {
    const { container } = render(<PassportPanel passport={PASSPORT} busy={false} onSave={vi.fn()} onEnrich={vi.fn()} />);
    expect(screen.getByText('Суть треда')).toBeTruthy();
    expect(screen.getByTestId('passport-source').textContent).toBe('Авто');
    expect(screen.getByTestId('passport-overview').textContent).toContain('Что происходит');
    expect(screen.getByTestId('passport-gist').textContent).toContain('В чём проблема');
    expect(screen.getByTestId('passport-next-step').textContent).toContain('Что нужно сделать');
    expect(screen.getByTestId('passport-overview').querySelectorAll('a, button')).toHaveLength(0);
    for (const id of ['passport-place', 'passport-tags', 'passport-points', 'title-lock-hint']) expect(screen.queryByTestId(id)).toBeNull();
    expect(container.querySelector('.passport-title')).toBeNull();
    expect(container.querySelector('[aria-label="Замок заголовка"]')).toBeNull();
    for (const text of ['Сборка падает на линковке', 'Ответственный и участники', '#GD-DevOps', '#ссылка', 'Обычный тред канала']) {
      expect(container.textContent).not.toContain(text);
    }
  });

  it('скрывает пустые строки, дубль gist=overview и показывает «Мало данных для сводки»', () => {
    const view = render(<PassportPanel passport={{ ...PASSPORT, gist: PASSPORT.overview ?? '', next_step: '' }} busy={false} onSave={vi.fn()} onEnrich={vi.fn()} />);
    expect(screen.getByTestId('passport-overview')).toBeTruthy();
    expect(screen.queryByTestId('passport-gist')).toBeNull();
    expect(screen.queryByTestId('passport-next-step')).toBeNull();
    view.rerender(<PassportPanel passport={{ ...PASSPORT, overview: '', gist: '', next_step: '', enriched_at: 1700000000000 }} busy={false} onSave={vi.fn()} onEnrich={vi.fn()} />);
    expect(screen.getByTestId('passport-empty').textContent).toBe('Мало данных для сводки');
    expect(screen.getByTestId('passport-source').textContent).toBe('LLM');
    expect(screen.queryByTestId('passport-overview')).toBeNull();
    expect(document.body.textContent).not.toContain(BOILERPLATE);
  });

  it('DotMenu: «Править суть» и «Обновить через LLM» (disabled без LLM); правка сохраняет title_locked', async () => {
    const onSave = vi.fn();
    const onEnrich = vi.fn();
    const view = render(<PassportPanel passport={PASSPORT} busy={false} llmAvailable={false} llmStatusReason="LLM_DISABLED" onSave={onSave} onEnrich={onEnrich} />);
    fireEvent.click(screen.getByTestId('passport-menu'));
    expect((await screen.findByTestId('menu-item-passport-enrich')).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('menu-item-passport-enrich').textContent).toContain('Обновить через LLM');
    expect(screen.getByTestId('menu-item-passport-edit').textContent).toContain('Править суть');
    fireEvent.click(screen.getByTestId('menu-item-passport-edit'));
    expect(screen.getByTestId('passport-edit-form')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Заголовок треда'), { target: { value: 'Ручной заголовок' } });
    expect(screen.getByTestId('title-lock-hint')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ title: 'Ручной заголовок', title_locked: 1, title_source: 'manual', overview: PASSPORT.overview }));
    expect(onEnrich).not.toHaveBeenCalled();
    expect(view.container.querySelectorAll('button button')).toHaveLength(0);
  });
});

describe('UX-v20 ThreadChatPanel: спокойное offline-состояние', () => {
  it('без LLM и без сообщений: одно offline-сообщение с причиной и ссылкой настроек без дублей', async () => {
    const calls = installBridge(() => ({ session, messages: [] }));
    const onOpenSettings = vi.fn();
    const view = render(<ThreadChatPanel scopeKind="thread" scopeId="th-1" defaultOpen llmAvailable={false} llmStatusReason="LLM_DISABLED" onOpenSettings={onOpenSettings} />);
    const offline = screen.getByTestId('chat-offline-state');
    expect(offline.textContent).toContain('Чат с моделью отключён — LLM отключён в настройках');
    expect(screen.queryByTestId('chat-llm-hint')).toBeNull();
    fireEvent.click(within(offline).getByTestId('chat-open-settings'));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('chat-quick-prompts')).toBeNull();
    expect(document.querySelectorAll('.ice-prompt-chip')).toHaveLength(0);
    await waitFor(() => expect(calls.some((p) => p.startsWith('/chat/sessions/thread/th-1'))).toBe(true));
    view.unmount();

    const openToken = vi.fn();
    render(<LlmTokenContext.Provider value={openToken}><ThreadChatPanel scopeKind="thread" scopeId="th-1" defaultOpen llmAvailable={false} llmStatusReason="LLM_TOKEN_MISSING" /></LlmTokenContext.Provider>);
    fireEvent.click(within(screen.getByTestId('chat-offline-state')).getByRole('button', { name: 'Задать токен LLM' }));
    expect(openToken).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('chat-open-settings')).toBeNull();
    cleanup();

    installBridge(() => ({ session, messages: [{ id: 1, session_id: 's1', generation: 1, seq: 1, role: 'assistant', content: 'Сохранённый ответ', created_at: 2 }] }));
    render(<ThreadChatPanel scopeKind="thread" scopeId="th-1" defaultOpen llmAvailable={false} llmStatusReason="LLM_DISABLED" />);
    await waitFor(() => expect(screen.getByTestId('chat-messages').textContent).toContain('Сохранённый ответ'));
    expect(screen.queryByTestId('chat-offline-state')).toBeNull();
    expect(screen.getByTestId('chat-llm-hint').textContent).toBe('LLM отключён в настройках');
    fireEvent.click(screen.getByTestId('thread-chat-menu'));
    expect((await screen.findByTestId('menu-item-thread-clear')).getAttribute('aria-disabled')).not.toBe('true');
  });
});

describe('UX-v20 статические гейты REQ-03', () => {
  it('LOC-капы, minimal-chrome стили и отсутствие raw-цветов в UI-файлах правой панели', () => {
    const caps: Array<[string, number]> = [
      ['components/PassportPanel.tsx', 130], ['components/PassportMetaSection.tsx', 300], ['components/SidePanel.tsx', 300],
      ['components/ThreadChatPanel.tsx', 300], ['side-panel.css', 290], ['styles/agent-chat.css', 260],
      ['App.test.tsx', 300], ['test/ux-v15-ice-chat.test.tsx', 240], ['test/ux-v20-unified-right-panel.test.tsx', 300],
    ];
    for (const [rel, max] of caps) {
      const src = readFileSync(resolve(SRC_DIR, rel), 'utf8');
      expect(src.replace(/\n$/, '').split('\n').length, `${rel} LOC`).toBeLessThanOrEqual(max);
      if (!rel.includes('test')) expect(src, `${rel} raw colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
    expect(readFileSync(resolve(SRC_DIR, 'components/SidePanel.tsx'), 'utf8')).not.toContain('side-panel-tabs');
    const chatCss = readFileSync(resolve(SRC_DIR, 'styles/agent-chat.css'), 'utf8');
    expect(chatCss).toMatch(/\.ice-prompt-chip\s*\{[^}]*border:\s*none;[^}]*background:\s*transparent;/);
    expect(chatCss).toMatch(/\.ice-inline-link\s*\{[^}]*border:\s*none;[^}]*background:\s*transparent;/);
  });
});
