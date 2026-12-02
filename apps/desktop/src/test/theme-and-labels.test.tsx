import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ThreadMessage, UiAppearance } from '../api/types';
import { applyAppearance, cacheTheme, initFirstFrameTheme, normalizeTheme, THEME_STORAGE_KEY } from '../theme';
import { useUiSettings } from '../hooks/useUiSettings';
import { displayAuthorLabel, displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { formatCoreStatusLabel, formatThreadStatusLabel } from '../lib/statusLabels';
import { AppearanceSection } from '../components/settings/AppearanceSection';
import { ThemeQuickToggle } from '../components/ThemeQuickToggle';
import MessageFeed from '../components/MessageFeed';
import { DraftComposer } from '../components/DraftComposer';
import { buildPostMenuItems, type PostMenuEntry } from '../components/menu/postMenuItems';
import { buildThreadMenuItems, type ThreadMenuEntry } from '../components/menu/threadMenuItems';
import { installMockBridge } from './mm-bridge-mock';

const CANONICAL_THEMES = [
  'mattermost-denim', 'mattermost-quartz', 'mattermost-onyx', 'sber-corporate', 'telegram-classic',
] as const;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (idx) => Array.from(map.keys())[idx] ?? null,
    removeItem: (key) => { map.delete(key); },
    setItem: (key, val) => { map.set(key, String(val)); },
  };
}

function resetRootAttrs(): void {
  for (const attr of Array.from(document.documentElement.attributes)) {
    if (attr.name.startsWith('data-') || attr.name === 'style') document.documentElement.removeAttribute(attr.name);
  }
}

function SettingsHarness({ coreReady }: { coreReady: boolean }) {
  const { theme, appearance, statusText, setPreset, updateAppearance } = useUiSettings(coreReady);
  return (
    <div>
      <span data-testid="hook-theme">{theme}</span>
      <span data-testid="hook-sidebar">{appearance.sidebar_mode}</span>
      <span data-testid="hook-feed">{appearance.feed_style}</span>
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
    if ('children' in item && Array.isArray(item.children)) {
      out.push(...collectMenuEntries(item.children as ThreadMenuEntry[]));
    }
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetRootAttrs();
  });

  it('проверяет 5 канонических тем, дефолт mattermost-denim (compact, bubbles) и миграцию sber -> sber-corporate', () => {
    for (const id of CANONICAL_THEMES) expect(normalizeTheme(id)).toBe(id);
    expect(normalizeTheme('dark')).toBe('mattermost-denim');
    expect(normalizeTheme('sber')).toBe('sber-corporate');
    expect(initFirstFrameTheme()).toBe('mattermost-denim');
    expect(document.documentElement.dataset.theme).toBe('mattermost-denim');
    expect(document.documentElement.dataset.sidebar).toBe('compact');
    expect(document.documentElement.dataset.feed).toBe('bubbles');

    localStorage.setItem(THEME_STORAGE_KEY, 'sber');
    expect(initFirstFrameTheme()).toBe('sber-corporate');
    expect(document.documentElement.dataset.theme).toBe('sber-corporate');
    cacheTheme('telegram-classic');
    applyAppearance('mattermost-quartz');
    expect(initFirstFrameTheme()).toBe('telegram-classic');
  });

  it('useUiSettings мигрирует legacy sber, держит очередь офлайн, слушает SSE и переключает вид бокового меню', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sber');
    const mock = installMockBridge();
    const origRequest = window.mmApi!.request;
    let failPatch = true;
    window.mmApi!.request = async <T,>(path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
      if (path === '/settings/ui' && init?.method === 'PATCH' && failPatch) throw new Error('core offline');
      return origRequest<T>(path, init);
    };

    const { rerender } = render(<SettingsHarness coreReady={false} />);
    expect(screen.getByTestId('hook-theme').textContent).toBe('sber-corporate');
    expect(screen.getByTestId('hook-sidebar').textContent).toBe('compact');
    expect(screen.getByTestId('hook-feed').textContent).toBe('bubbles');

    fireEvent.click(screen.getByRole('button', { name: 'Нормальное' }));
    await waitFor(() => expect(screen.getByTestId('hook-status').textContent).toContain('применена локально'));
    expect(document.documentElement.dataset.sidebar).toBe('normal');
    fireEvent.click(screen.getByRole('button', { name: 'Широкое' }));
    expect(document.documentElement.dataset.sidebar).toBe('wide');
    fireEvent.click(screen.getByRole('button', { name: 'Компактное' }));
    expect(document.documentElement.dataset.sidebar).toBe('compact');

    failPatch = false;
    rerender(<SettingsHarness coreReady={true} />);
    await waitFor(() => expect(screen.getByTestId('hook-status').textContent).toBe('Тема сохранена'));
    expect(mock.calls.some((c) => c.path === '/settings/ui' && c.method === 'PATCH')).toBe(true);

    act(() => {
      mock.emit({
        type: 'settings.updated',
        scope: 'ui_v2',
        rev: 2,
        settings: {
          schema_version: 2,
          theme: 'mattermost-onyx',
          appearance: { sidebar_mode: 'wide', feed_style: 'bubbles', density: 'cozy', bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {} },
        },
      });
    });
    await waitFor(() => expect(screen.getByTestId('hook-theme').textContent).toBe('mattermost-onyx'));
    expect(document.documentElement.dataset.theme).toBe('mattermost-onyx');
    expect(document.documentElement.dataset.sidebar).toBe('wide');
  });

  it('AppearanceSection: триггер открывает listbox из 5 тем, aria-selected и ArrowDown -> Enter', () => {
    const onChange = vi.fn();
    const appearance: UiAppearance = {
      sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy', bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {},
    };
    render(
      <>
        <AppearanceSection theme="mattermost-denim" appearance={appearance} onChange={onChange} onAppearanceChange={vi.fn()} statusText="Тема сохранена" />
        <ThemeQuickToggle theme="mattermost-denim" onChange={onChange} />
      </>,
    );
    const trigger = screen.getByTestId('theme-select-trigger');
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('theme-preset-grid')).toBeNull();

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const listbox = screen.getByTestId('theme-preset-grid');
    expect(listbox.getAttribute('role')).toBe('listbox');
    expect(within(listbox).getAllByRole('option')).toHaveLength(CANONICAL_THEMES.length);
    expect(listbox.querySelectorAll('button button')).toHaveLength(0);
    for (const id of CANONICAL_THEMES) {
      const option = within(listbox).getByTestId(`theme-option-${id}`);
      expect(option.getAttribute('role')).toBe('option');
      expect(option.getAttribute('data-theme-preview')).toBe(id);
      expect(option.getAttribute('aria-selected')).toBe(id === 'mattermost-denim' ? 'true' : 'false');
    }

    const denimOption = screen.getByTestId('theme-option-mattermost-denim');
    const quartzOption = screen.getByTestId('theme-option-mattermost-quartz');
    expect(document.activeElement).toBe(denimOption);
    fireEvent.keyDown(denimOption, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(quartzOption);
    fireEvent.keyDown(quartzOption, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('mattermost-quartz');
    expect(screen.queryByTestId('theme-preset-grid')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(screen.getByTestId('theme-toggle-sber'));
    expect(onChange).toHaveBeenCalledWith('sber-corporate');
  });

  it('выравнивает свои, чужие и неизвестные сообщения, показывает баннер при me_user_id: null и экранирует HTML', () => {
    const msgs: ThreadMessage[] = [
      { id: 'm1', author: 'Я', text: 'Моё сообщение', ts: 1000, user_id: 'u-me' },
      { id: 'm2', author: 'Иван', text: 'Привет <img src=x onerror=alert(1)>', ts: 2000, user_id: 'u-ivan' },
      { id: 'm3', author: 'Гость', text: 'Анонимное сообщение', ts: 3000 },
    ];
    const { container, rerender } = render(<MessageFeed messages={msgs} threadId="t1" meUserId="u-me" />);
    expect(screen.queryByTestId('self-unknown-banner')).toBeNull();
    expect(container.querySelector('[data-row-key="m1"]')?.getAttribute('data-self')).toBe('true');
    expect(container.querySelector('[data-row-key="m2"]')?.getAttribute('data-self')).toBe('false');
    expect(container.querySelector('[data-row-key="m3"]')?.getAttribute('data-self')).toBe('unknown');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[onerror]')).toBeNull();
    expect(screen.getByText(/<img src=x onerror=alert\(1\)>/)).toBeTruthy();

    rerender(<MessageFeed messages={msgs} threadId="t1" meUserId={null} />);
    expect(screen.getByTestId('self-unknown-banner')).toBeTruthy();
    for (const id of ['m1', 'm2', 'm3']) {
      expect(container.querySelector(`[data-row-key="${id}"]`)?.getAttribute('data-self')).toBe('unknown');
    }
  });

  it('исключает write-действия MM в меню, санитизирует подписи и сохраняет DraftComposer локально', async () => {
    const forbiddenRe = /\b(edit|delete|remove|react|reaction|forward|report)\b|редактир|удалит|реакц|пересл|пожалов|отправить в (mm|mattermost)/i;
    const postItems = collectMenuEntries(buildPostMenuItems({ message: { id: 'p1', author: 'Иван', text: 'Текст', ts: 1 }, threadId: 't1', mmUrl: 'https://mm.example.test' }));
    const threadItems = collectMenuEntries(buildThreadMenuItems({ threadId: 't1', mmUrl: 'https://mm.example.test', channelId: 'ch1', userId: 'u1' }));
    expect(postItems.length).toBeGreaterThan(0);
    expect(threadItems.length).toBeGreaterThan(0);
    for (const entry of [...postItems, ...threadItems]) {
      expect(entry.id).not.toMatch(forbiddenRe);
      expect(entry.label).not.toMatch(forbiddenRe);
    }
    expect(displayChannelLabel({ channel_name: 'u_alpha123__u_beta456', is_dm: true })).toBe('Личные сообщения');
    expect(displayAuthorLabel('xyz9876543210xyz9876543210')).toBe('Участник');
    expect(displayThreadTitle({ title: 'u_alpha123__u_beta456', is_dm: true })).toBe('Личный диалог');
    expect(formatThreadStatusLabel('needs_reply')).toEqual({ label: 'Требует ответа', tone: 'wait' });
    expect(formatCoreStatusLabel('ready')).toEqual({ label: 'Ядро: работает', tone: 'success' });

    const writeText = vi.fn().mockResolvedValue(undefined);
    const openExternalSafe = vi.fn().mockResolvedValue({ ok: true });
    Object.assign(navigator, { clipboard: { writeText } });
    (window as unknown as { mostiq?: unknown }).mostiq = { openExternalSafe };
    render(<DraftComposer threadId="t-42" mmUrl="https://mm.example.test" />);
    fireEvent.change(screen.getByTestId('draft-composer-input'), { target: { value: 'Ответил по сборке' } });
    expect(localStorage.getItem('mostiq_draft_t-42')).toBe('Ответил по сборке');
    fireEvent.click(screen.getByTestId('draft-copy-open-btn'));
    await waitFor(() => expect(screen.getByTestId('draft-status').textContent).toContain('Черновик скопирован'));
    expect(writeText).toHaveBeenCalledWith('Ответил по сборке');
    expect(openExternalSafe).toHaveBeenCalledWith('https://mm.example.test/_redirect/pl/t-42');
  });
});
