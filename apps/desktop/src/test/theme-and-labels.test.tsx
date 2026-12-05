// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ThreadMessage, UiAppearance } from '../api/types';
import { applyAppearance, cacheTheme, initFirstFrameTheme, normalizeTheme, THEME_STORAGE_KEY } from '../theme';
import { useUiSettings } from '../hooks/useUiSettings';
import { displayAuthorLabel, displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { formatCoreStatusLabel, formatThreadStatusLabel } from '../lib/statusLabels';
import { AppearanceSection } from '../components/settings/AppearanceSection';
import { TopBar } from '../components/TopBar';
import MessageFeed from '../components/MessageFeed';
import { DraftComposer } from '../components/DraftComposer';
import { buildPostMenuItems, type PostMenuEntry } from '../components/menu/postMenuItems';
import { buildThreadMenuItems, type ThreadMenuEntry } from '../components/menu/threadMenuItems';
import { installMockBridge } from './mm-bridge-mock';
const CANONICAL_THEMES = ['mattermost-denim', 'mattermost-quartz', 'mattermost-onyx', 'sber-corporate', 'telegram-classic'] as const;
const APPEARANCE: UiAppearance = { sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy', bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {} };
function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; }, clear: () => map.clear(), getItem: (key) => map.get(key) ?? null,
    key: (idx) => Array.from(map.keys())[idx] ?? null, removeItem: (key) => { map.delete(key); }, setItem: (key, val) => { map.set(key, String(val)); },
  };
}
function resetRootAttrs(): void {
  for (const a of Array.from(document.documentElement.attributes))
    if (a.name.startsWith('data-') || a.name === 'style') document.documentElement.removeAttribute(a.name);
}
function SettingsHarness({ coreReady }: { coreReady: boolean }) {
  const { theme, appearance, statusText, setPreset, updateAppearance } = useUiSettings(coreReady);
  return (
    <div>
      <span data-testid="hook-theme">{theme}</span><span data-testid="hook-sidebar">{appearance.sidebar_mode}</span>
      <span data-testid="hook-status">{statusText ?? ''}</span>
      <AppearanceSection theme={theme} appearance={appearance} onChange={(id) => void setPreset(id)} onAppearanceChange={(patch) => void updateAppearance(patch)} statusText={statusText} />
    </div>
  );
}
function collectMenuEntries(entries: ReadonlyArray<PostMenuEntry | ThreadMenuEntry>): Array<{ id: string; label: string }> {
  const out: Array<{ id: string; label: string }> = [];
  for (const item of entries) {
    if (item.kind === 'separator') continue;
    out.push({ id: item.id, label: item.label });
    if ('children' in item && Array.isArray(item.children)) out.push(...collectMenuEntries(item.children as ThreadMenuEntry[]));
  }
  return out;
}
describe('themes, sidebar modes, message alignment, XSS safety & read-only menus', () => {
  beforeEach(() => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
    resetRootAttrs();
  });
  afterEach(() => {
    cleanup(); delete window.mmApi; delete (window as unknown as { mostiq?: unknown }).mostiq;
    vi.unstubAllGlobals(); vi.restoreAllMocks(); resetRootAttrs();
  });
  it('5 канонических тем, дефолт mattermost-denim (compact, bubbles) и миграция sber -> sber-corporate', () => {
    expect(CANONICAL_THEMES.map((t) => normalizeTheme(t))).toEqual([...CANONICAL_THEMES]);
    expect([normalizeTheme('dark'), normalizeTheme('sber')]).toEqual(['mattermost-denim', 'sber-corporate']);
    expect(initFirstFrameTheme()).toBe('mattermost-denim');
    expect(document.documentElement.dataset).toMatchObject({ theme: 'mattermost-denim', sidebar: 'compact', feed: 'bubbles' });
    localStorage.setItem(THEME_STORAGE_KEY, 'sber'); expect(initFirstFrameTheme()).toBe('sber-corporate'); expect(document.documentElement.dataset.theme).toBe('sber-corporate');
    cacheTheme('telegram-classic'); applyAppearance('mattermost-quartz');
    expect(initFirstFrameTheme()).toBe('telegram-classic');
  });
  it('useUiSettings мигрирует legacy sber, держит очередь офлайн, слушает SSE и переключает вид бокового меню', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sber'); const mock = installMockBridge();
    const origRequest = window.mmApi!.request; let failPatch = true;
    window.mmApi!.request = async <T,>(path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
      if (path === '/settings/ui' && init?.method === 'PATCH' && failPatch) throw new Error('core offline');
      return origRequest<T>(path, init);
    };
    const { rerender } = render(<SettingsHarness coreReady={false} />); const text = (tid: string) => screen.getByTestId(tid).textContent;
    expect([text('hook-theme'), text('hook-sidebar')]).toEqual(['sber-corporate', 'compact']);
    fireEvent.click(screen.getByRole('button', { name: 'Нормальное' }));
    await waitFor(() => expect(text('hook-status')).toContain('применена локально'));
    expect(document.documentElement.dataset.sidebar).toBe('normal');
    fireEvent.click(screen.getByRole('button', { name: 'Широкое' })); expect(document.documentElement.dataset.sidebar).toBe('wide');
    fireEvent.click(screen.getByRole('button', { name: 'Компактное' })); expect(document.documentElement.dataset.sidebar).toBe('compact');
    failPatch = false; rerender(<SettingsHarness coreReady={true} />);
    await waitFor(() => expect(text('hook-status')).toBe('Тема сохранена'));
    const patched = (theme?: string) => mock.calls.some((c) => c.path === '/settings/ui' && c.method === 'PATCH' && (!theme || c.body?.theme === theme)); expect(patched()).toBe(true);
    fireEvent.click(screen.getByTestId('theme-select-trigger')); fireEvent.click(screen.getByTestId('theme-option-telegram-classic'));
    await waitFor(() => expect(text('hook-theme')).toBe('telegram-classic'));
    expect(document.documentElement.dataset.theme).toBe('telegram-classic'); expect(patched('telegram-classic')).toBe(true);
    act(() => { mock.emit({ type: 'settings.updated', scope: 'ui_v2', rev: 2, settings: { schema_version: 2, theme: 'mattermost-onyx', appearance: { ...APPEARANCE, sidebar_mode: 'wide' } } }); });
    await waitFor(() => expect(text('hook-theme')).toBe('mattermost-onyx')); expect(document.documentElement.dataset).toMatchObject({ theme: 'mattermost-onyx', sidebar: 'wide' });
  });
  it('REQ-02: TopBar без ThemeQuickToggle, AppearanceSection в Настройках сохраняет выбор из 5 тем', () => {
    const onChange = vi.fn(); render(
      <>
        <TopBar status={{ state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 }} meName="alice" sidePanelOpen onConnectMm={vi.fn()} onToggleSidePanel={vi.fn()} />
        <AppearanceSection theme="mattermost-denim" appearance={APPEARANCE} onChange={onChange} onAppearanceChange={vi.fn()} statusText="Тема сохранена" />
      </>,
    );
    for (const tid of ['theme-quick-toggle', 'theme-toggle-sber', 'theme-toggle-mm', 'theme-preset-grid', 'mm-connect-topbar-btn']) expect(screen.queryByTestId(tid)).toBeNull();
    expect([document.querySelectorAll('header.topbar button').length, Boolean(screen.getByTestId('team-switcher'))]).toEqual([0, true]);
    const trigger = screen.getByTestId('theme-select-trigger'); expect([trigger.getAttribute('aria-haspopup'), trigger.getAttribute('aria-expanded')]).toEqual(['listbox', 'false']);
    fireEvent.click(trigger); expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const listbox = screen.getByTestId('theme-preset-grid'); expect(listbox.getAttribute('role')).toBe('listbox');
    expect(within(listbox).getAllByRole('option')).toHaveLength(CANONICAL_THEMES.length); expect(listbox.querySelectorAll('button button')).toHaveLength(0);
    for (const id of CANONICAL_THEMES) {
      const opt = within(listbox).getByTestId(`theme-option-${id}`);
      expect([opt.getAttribute('role'), opt.getAttribute('data-theme-preview'), opt.getAttribute('aria-selected')]).toEqual(['option', id, id === 'mattermost-denim' ? 'true' : 'false']);
    }
    const denim = screen.getByTestId('theme-option-mattermost-denim'); expect(document.activeElement).toBe(denim); fireEvent.keyDown(denim, { key: 'ArrowDown' });
    const quartz = screen.getByTestId('theme-option-mattermost-quartz');
    expect(document.activeElement).toBe(quartz); fireEvent.keyDown(quartz, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('mattermost-quartz');
    expect([screen.queryByTestId('theme-preset-grid'), trigger.getAttribute('aria-expanded')]).toEqual([null, 'false']);
    fireEvent.click(trigger); fireEvent.click(screen.getByTestId('theme-option-sber-corporate'));
    expect(onChange).toHaveBeenCalledWith('sber-corporate');
  });
  it('выравнивает свои, чужие и неизвестные сообщения, показывает баннер при me_user_id: null и экранирует HTML', () => {
    const msgs: ThreadMessage[] = [
      { id: 'm1', author: 'Я', text: 'Моё сообщение', ts: 1000, user_id: 'u-me' },
      { id: 'm2', author: 'Иван', text: 'Привет <img src=x onerror=alert(1)>', ts: 2000, user_id: 'u-ivan' },
      { id: 'm3', author: 'Гость', text: 'Анонимное сообщение', ts: 3000 },
    ];
    const { container, rerender } = render(<MessageFeed messages={msgs} threadId="t1" meUserId="u-me" />);
    expect(screen.queryByTestId('self-unknown-banner')).toBeNull(); const selfOf = (id: string) => container.querySelector(`[data-row-key="${id}"]`)?.getAttribute('data-self');
    expect([selfOf('m1'), selfOf('m2'), selfOf('m3')]).toEqual(['true', 'false', 'unknown']);
    expect([container.querySelector('img[src="x"]'), container.querySelector('[onerror]')]).toEqual([null, null]); expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();
    rerender(<MessageFeed messages={msgs} threadId="t1" meUserId={null} />); expect(screen.getByTestId('self-unknown-banner')).toBeTruthy();
    expect(['m1', 'm2', 'm3'].map(selfOf)).toEqual(['unknown', 'unknown', 'unknown']);
  });
  it('исключает write-действия MM в меню, санитизирует подписи и сохраняет DraftComposer локально', async () => {
    const forbiddenRe = /\b(edit|delete|remove|forward|report)\b|редактир|удалит|пересл|пожалов|отправить в (mm|mattermost)/i;
    const postItems = collectMenuEntries(buildPostMenuItems({ message: { id: 'p1', author: 'Иван', text: 'Текст', ts: 1 }, threadId: 't1', mmUrl: 'https://mm.example.test' }));
    const threadItems = collectMenuEntries(buildThreadMenuItems({ threadId: 't1', mmUrl: 'https://mm.example.test', channelId: 'ch1', userId: 'u1' }));
    expect([postItems.length > 0, threadItems.length > 0]).toEqual([true, true]);
    expect(postItems.some((e) => e.id === 'post-react-menu')).toBe(true);
    for (const e of [...postItems, ...threadItems]) expect(`${e.id} ${e.label}`).not.toMatch(forbiddenRe);
    expect([displayChannelLabel({ channel_name: 'u_alpha123__u_beta456', is_dm: true }), displayAuthorLabel('xyz9876543210xyz9876543210'), displayThreadTitle({ title: 'u_alpha123__u_beta456', is_dm: true })]).toEqual(['Личные сообщения', '', 'Личная переписка']);
    expect([formatThreadStatusLabel('needs_reply'), formatCoreStatusLabel('ready')]).toEqual([{ label: 'Требует ответа', tone: 'wait' }, { label: 'Ядро: работает', tone: 'success' }]);
    const writeText = vi.fn().mockResolvedValue(undefined); const openExternalSafe = vi.fn().mockResolvedValue({ ok: true });
    Object.assign(navigator, { clipboard: { writeText } }); (window as unknown as { mostiq?: unknown }).mostiq = { openExternalSafe };
    render(<DraftComposer threadId="t-42" mmUrl="https://mm.example.test" />);
    fireEvent.change(screen.getByTestId('draft-composer-input'), { target: { value: 'Ответил по сборке' } });
    expect(localStorage.getItem('mostiq_draft_t-42')).toBe('Ответил по сборке');
    fireEvent.click(screen.getByTestId('composer-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-copy-open'));
    await waitFor(() => expect(screen.getByTestId('mm-send-status').textContent).toContain('Черновик скопирован'));
    expect(writeText).toHaveBeenCalledWith('Ответил по сборке');
    expect(openExternalSafe).toHaveBeenCalledWith('https://mm.example.test/_redirect/pl/t-42');
  });

  it('переключает раскладку сообщений (compact_slack / card_top) и схлопывание ботов (bot_collapse)', async () => {
    installMockBridge();
    render(<SettingsHarness coreReady={false} />);
    fireEvent.click(screen.getByTestId('knob-message-layout-card_top'));
    expect(document.documentElement.dataset.messageLayout).toBe('card_top');
    fireEvent.click(screen.getByTestId('knob-bot-collapse'));
    expect(document.documentElement.dataset.botCollapse).toBe('false');
  });
});
