// @vitest-environment jsdom
// W3-03B (REQ-01..REQ-08): TopBar, TopicRow, SettingsAccordion, sticky tabs, MmSendControls IPC-only,
// browser-only MM_SEND_IPC_REQUIRED, SSOT llm_available, GigaGateway /models и Passport overview/20..50.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MM_SEND_IPC_REQUIRED, MmSendError, sendMmMessage } from '../api/mmRealtime';
import type { CoreEvent, ExtendedPassport, MmBridge, MmConfirmSendPayload, ThreadSummary } from '../api/types';
import { buildThreadMenuItems, type ThreadMenuItem } from '../components/menu/threadMenuItems';
import MmSendControls from '../components/MmSendControls';
import { TopicRowItem } from '../components/nav/TopicRow';
import { clampSummaryWindow } from '../components/PassportMetaSection';
import PassportPanel from '../components/PassportPanel';
import SearchWorkspace from '../components/SearchWorkspace';
import SettingsPanel from '../components/SettingsPanel';
import SidePanel from '../components/SidePanel';
import ThreadHeader from '../components/ThreadHeader';
import TopBar from '../components/TopBar';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fetchSpy = vi.fn();
const BASE_PASSPORT: ExtendedPassport = {
  thread_id: 'th-1', title: 'Релиз Mostiq', title_locked: 0, title_source: 'auto',
  overview: 'Запуск real-time клиента', gist: 'Согласованы сроки релиза', summary_window_posts: 35,
  pains: ['Нет VPN'], status: 'needs_reply', channel_id: 'ch-1', channel_name: 'sdk-dev', is_dm: false, enriched_at: null,
};

function installCoreBridge(llmAvailable: boolean, reason: string | null = null) {
  const listeners: ((ev: CoreEvent) => void)[] = [];
  const models = [{ id: 'GigaChat/GigaChat-4-708B-A41' }, { id: 'qwen-32b' }];
  const bridge: MmBridge = {
    async request<T>(path: string): Promise<T> {
      if (path.startsWith('/settings/llm/models')) return { ok: llmAvailable, models, default_model: models[0].id, llm_available: llmAvailable, llm_status_reason: reason } as T;
      if (path.startsWith('/settings/llm') || path.startsWith('/llm/status')) return { settings: { base_url: 'https://foundation-models.api.cloud.ru/v1', model: 'legacy-404', passport_summary_posts: 35 }, has_token: true, llm_available: llmAvailable, llm_status_reason: reason, llm_checked_at: 1700000000000 } as T;
      if (path.startsWith('/settings/notifications')) return { silent_toasts: true, mention_override: true, mention_sound: true, alert_auto_detect: true } as T;
      if (path.startsWith('/mm/session')) return { mm_url: 'https://mm.sberdevices.ru', has_session: true, status: 'connected' } as T;
      return { channels: [] } as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
    onEvent(cb) { listeners.push(cb); return () => { const i = listeners.indexOf(cb); if (i >= 0) listeners.splice(i, 1); }; },
    async toast() {},
  };
  window.mmApi = bridge;
  return { emit: (ev: CoreEvent) => listeners.forEach((fn) => fn(ev)) };
}

beforeEach(() => { vi.stubGlobal('fetch', fetchSpy); });
afterEach(() => { cleanup(); delete window.mmApi; delete window.mostiq; vi.unstubAllGlobals(); fetchSpy.mockClear(); });

describe('REQ-01..REQ-02: TopBar без ThemeQuickToggle и TopicRow', () => {
  it('TopBar без theme-quick-toggle; TopicRow с превью, иконками и 0 вложенных button', () => {
    installCoreBridge(true);
    const bar = render(<TopBar status={null} meName="aazhiryakov" sidePanelOpen onConnectMm={vi.fn()} onToggleSidePanel={vi.fn()} />);
    expect(bar.container.querySelector('[data-testid="theme-quick-toggle"]')).toBeNull();
    expect(bar.container.querySelectorAll('button button')).toHaveLength(0);
    const topic: ThreadSummary = { id: 'th-1', title: 'Инцидент', first_preview: 'Первое сообщение треда', notify_enabled: 1, sound_enabled: 0, last_post_at: 1700000000000 };
    const row = render(<TopicRowItem topic={topic} selected={false} onSelect={vi.fn()} sidebarMode="normal" />);
    expect(row.container.querySelector('.thread-preview')?.textContent).toBe('Первое сообщение треда');
    expect(row.getByLabelText(/Уведомления включены/)).toBeTruthy();
    expect(row.getByLabelText(/Звук отключён/)).toBeTruthy();
    expect((row.container.querySelector('[data-row-key="topic-th-1"]') as HTMLElement).style.height).toMatch(/^\d+px$/);
    expect(row.container.querySelectorAll('button button')).toHaveLength(0);
    expect(fetchSpy.mock.calls.every(([url, init]) => String(url).startsWith('/api/users/') && init?.method === 'GET')).toBe(true);
  });
});

describe('REQ-03..REQ-04, REQ-07: аккордеоны, sticky вкладки и каталог GigaGateway', () => {
  it('SidePanel без вкладок (паспорт + чат вместе); SettingsAccordion сворачивается и подгружает /settings/llm/models', async () => {
    installCoreBridge(true);
    expect(readFileSync(resolve(SRC_DIR, 'side-panel.css'), 'utf8')).not.toMatch(/\.side-panel-tabs/);
    const side = render(<SidePanel passport={BASE_PASSPORT} enriching={false} onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId="th-1" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable />);
    expect(side.queryAllByRole('tab')).toHaveLength(0);
    expect(side.getByTestId('passport-panel')).toBeTruthy();
    expect(side.getByTestId('thread-chat-panel')).toBeTruthy();
    side.unmount();
    const settings = render(<SettingsPanel threadId="th-1" channelId="ch-1" channelName="sdk-dev" />);
    for (const id of ['appearance', 'mm-connection', 'channel', 'policy', 'anti-noise', 'llm']) {
      expect(settings.getByTestId(`${id}-accordion-toggle`).getAttribute('aria-expanded')).toBe('false');
    }
    const toggle = settings.getByTestId('mm-connection-accordion-toggle');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const llmToggle = settings.getByTestId('llm-accordion-toggle');
    fireEvent.click(llmToggle);
    expect(llmToggle.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(settings.getByTestId('llm-availability-status').textContent).toContain('LLM доступен · моделей: 2'));
    await waitFor(() => expect((settings.getByLabelText('LLM Модель') as HTMLInputElement).value).toBe('GigaChat/GigaChat-4-708B-A41'));
    expect(settings.getByTestId('llm-has-token').textContent).toContain('задан');
    expect((settings.getByLabelText('LLM Base URL') as HTMLInputElement).value).toBe('https://foundation-models.api.cloud.ru/v1');
    expect(Array.from(settings.container.querySelectorAll('#mostiq-llm-models option')).map((o) => o.getAttribute('value'))).toEqual(['GigaChat/GigaChat-4-708B-A41', 'qwen-32b']);
    expect(settings.container.querySelectorAll('button button')).toHaveLength(0);
  });
});

describe('REQ-05: MmSendControls IPC-only (AD-001) и блокировка browser-only', () => {
  it('вызывает window.mostiq.mmConfirmSend строго с { thread_id, text } без меток канала/получателя', async () => {
    const mmConfirmSend = vi.fn(async (_p: MmConfirmSendPayload) => ({ ok: true, post_id: 'p-1', thread_id: 'th-1' }));
    const onSent = vi.fn();
    window.mostiq = { mmConfirmSend };
    const { container } = render(<MmSendControls threadId="th-1" text="Привет" onSent={onSent} />);
    fireEvent.click(screen.getByTestId('mm-send-btn'));
    await waitFor(() => expect(mmConfirmSend).toHaveBeenCalledTimes(1));
    const payload = mmConfirmSend.mock.calls[0]?.[0];
    expect(payload && Object.keys(payload).sort()).toEqual(['text', 'thread_id']);
    expect(payload).toEqual({ thread_id: 'th-1', text: 'Привет' });
    expect(screen.getByTestId('mm-send-status').textContent).toBe('Сообщение отправлено в Mattermost');
    expect(onSent).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });

  it('в browser-only режиме без Electron IPC кнопка disabled и sendMmMessage падает с MM_SEND_IPC_REQUIRED', async () => {
    render(<MmSendControls threadId="th-1" text="Привет" />);
    expect((screen.getByTestId('mm-send-btn') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('mm-send-ipc-hint').textContent).toContain(MM_SEND_IPC_REQUIRED);
    await expect(sendMmMessage({ thread_id: 'th-1', text: 'Привет' })).rejects.toMatchObject({ name: 'MmSendError', code: MM_SEND_IPC_REQUIRED });
    await expect(sendMmMessage({ thread_id: 'th-1', text: 'Привет' })).rejects.toBeInstanceOf(MmSendError);
    expect(fetchSpy.mock.calls.every(([url, init]) => String(url).startsWith('/api/users/') && init?.method === 'GET')).toBe(true);
  });
});

describe('REQ-06, REQ-08: SSOT llm_available и Паспорт overview/20..50', () => {
  it('SSOT llm_available=false отключает все 4 LLM-контрола и оживает по SSE llm.status', async () => {
    const { emit } = installCoreBridge(false, 'LLM_DISABLED');
    render(<>
      <ThreadHeader passport={BASE_PASSPORT} onSummarize={vi.fn()} onOpenPassport={vi.fn()} />
      <PassportPanel passport={BASE_PASSPORT} busy={false} llmAvailable={false} llmStatusReason="LLM_DISABLED" onSave={vi.fn()} onEnrich={vi.fn()} />
      <SearchWorkspace query="релиз" llmAssist={false} hits={[]} llmAnswer={null} visitedIds={{}} loading={false} error={null} focusSignal={0} onQueryChange={vi.fn()} onLlmAssistChange={vi.fn()} onSelectHit={vi.fn()} />
    </>);
    expect(screen.queryByTestId('header-summarize-btn')).toBeNull();
    expect(screen.queryByTestId('header-summarize-blocked-reason')).toBeNull();
    act(() => (screen.getByTestId('chat-header-dot-menu') as HTMLElement).click());
    await waitFor(() => expect(screen.getByTestId('menu-item-ai-summary').getAttribute('aria-disabled')).toBe('true'));
    expect(screen.getByTestId('menu-item-ai-summary').querySelector('.dot-menu__hint')?.textContent).toBe('LLM отключён в настройках');
    fireEvent.click(screen.getByTestId('passport-menu'));
    expect((await screen.findByTestId('menu-item-passport-enrich')).getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByTestId('menu-item-passport-enrich').querySelector('.dot-menu__hint')?.textContent).toBe('LLM отключён в настройках');
    expect((screen.getByTestId('center-search-llm') as HTMLInputElement).disabled).toBe(true);
    const aiItem = buildThreadMenuItems({ threadId: 'th-1', llmAvailable: false, llmStatusReason: 'LLM_DISABLED' }).find((i) => i.id === 'ai-summary') as ThreadMenuItem;
    expect(aiItem).toMatchObject({ disabled: true, ariaDisabled: true, reason: 'LLM отключён в настройках' });
    act(() => emit({ type: 'llm.status', llm_available: true, llm_status_reason: null }));
    if (!screen.queryByTestId('menu-item-ai-summary')) {
      act(() => (screen.getByTestId('chat-header-dot-menu') as HTMLElement).click());
    }
    await waitFor(() => expect(screen.getByTestId('menu-item-ai-summary').getAttribute('aria-disabled')).not.toBe('true'));
    expect((screen.getByTestId('center-search-llm') as HTMLInputElement).disabled).toBe(false);
  });
  it('Паспорт показывает overview и окно 20..50 (clampSummaryWindow) и сохраняет правку overview', async () => {
    expect([clampSummaryWindow(5), clampSummaryWindow(35), clampSummaryWindow(99)]).toEqual([20, 35, 50]);
    const onSave = vi.fn();
    const { container } = render(<PassportPanel passport={BASE_PASSPORT} busy={false} onSave={onSave} onEnrich={vi.fn()} />);
    expect(screen.getByTestId('passport-overview').textContent).toContain('Запуск real-time клиента');
    expect(screen.getByTestId('passport-gist').textContent).toContain('Согласованы сроки релиза');
    expect(screen.getByTestId('passport-source').textContent).toBe('Авто');
    fireEvent.click(screen.getByTestId('passport-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-passport-edit'));
    expect(screen.getByText('Суть (последние 35 сообщений)')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Общее описание'), { target: { value: 'Новое описание треда' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ overview: 'Новое описание треда' }));
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });
});
