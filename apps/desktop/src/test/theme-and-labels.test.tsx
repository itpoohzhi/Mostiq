import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { applyTheme, cacheTheme, initFirstFrameTheme, normalizeTheme, THEME_STORAGE_KEY } from '../theme';
import { useTheme } from '../hooks/useTheme';
import { displayAuthorLabel, displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { formatCoreStatusLabel, formatThreadStatusLabel } from '../lib/statusLabels';
import { AppearanceSection } from '../components/AppearanceSection';
import { ThemeQuickToggle } from '../components/ThemeQuickToggle';
import { DraftComposer } from '../components/DraftComposer';
import { installMockBridge } from './mm-bridge-mock';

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

function ThemeHarness({ coreReady }: { coreReady: boolean }) {
  const { theme, statusText, setTheme } = useTheme(coreReady);
  return (
    <div>
      <span data-testid="hook-theme">{theme}</span>
      <span data-testid="hook-status">{statusText ?? ''}</span>
      <button type="button" onClick={() => void setTheme('sber')}>to-sber</button>
    </div>
  );
}

describe('theme, FOUC prevention, useTheme reconciliation & labels', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
    Object.defineProperty(window, 'localStorage', { value: localStorage, configurable: true });
    delete document.documentElement.dataset.theme;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete document.documentElement.dataset.theme;
  });

  it('normalizeTheme и initFirstFrameTheme синхронно ставят data-theme без тёмного фолбэка', () => {
    expect(normalizeTheme('dark')).toBe('mattermost-denim');
    expect(normalizeTheme('sber')).toBe('sber-corporate');
    expect(initFirstFrameTheme()).toBe('mattermost-denim');
    expect(document.documentElement.dataset.theme).toBe('mattermost-denim');

    cacheTheme('sber-corporate');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('sber-corporate');
    applyTheme('mattermost-denim');
    expect(initFirstFrameTheme()).toBe('sber-corporate');
    expect(document.documentElement.dataset.theme).toBe('sber-corporate');
  });

  it('useTheme синхронизируется с Core, хранит 1-слотовую очередь офлайн и слушает SSE', async () => {
    const mock = installMockBridge();
    const origRequest = window.mmApi!.request;
    let failPatch = true;
    window.mmApi!.request = async <T,>(path: string, init?: { method?: string; body?: Record<string, unknown> }) => {
      if (path === '/settings/ui' && init?.method === 'PATCH' && failPatch) {
        throw new Error('core offline');
      }
      return origRequest<T>(path, init);
    };

    const { rerender } = render(<ThemeHarness coreReady={false} />);
    fireEvent.click(screen.getByText('to-sber'));
    await waitFor(() => expect(screen.getByTestId('hook-status').textContent).toContain('применена локально'));
    expect(document.documentElement.dataset.theme).toBe('sber');

    failPatch = false;
    rerender(<ThemeHarness coreReady={true} />);
    await waitFor(() => expect(screen.getByTestId('hook-status').textContent).toBe('Тема сохранена'));
    expect(mock.calls.some((c) => c.path === '/settings/ui' && c.method === 'PATCH')).toBe(true);

    act(() => {
      mock.emit({ type: 'settings.updated', scope: 'ui', settings: { theme: 'mattermost' } });
    });
    await waitFor(() => expect(screen.getByTestId('hook-theme').textContent).toBe('mattermost'));
    expect(document.documentElement.dataset.theme).toBe('mattermost');
  });

  it('displayLabel и statusLabels отфильтровывают raw ID и дают канонические подписи', () => {
    expect(displayChannelLabel({ channel_name: 'u_alpha123__u_beta456', is_dm: true })).toBe('Личные сообщения');
    expect(displayChannelLabel({ channel_name: 'abcdef1234567890abcdef1234', is_dm: false })).toBe('Канал');
    expect(displayAuthorLabel('xyz9876543210xyz9876543210')).toBe('Участник');
    expect(displayThreadTitle({ title: 'u_alpha123__u_beta456', is_dm: true })).toBe('Личный диалог');
    expect(formatThreadStatusLabel('needs_reply')).toEqual({ label: 'Требует ответа', tone: 'wait' });
    expect(formatThreadStatusLabel('unexpected')).toEqual({ label: 'Статус уточняется', tone: 'neutral' });
    expect(formatCoreStatusLabel('ready')).toEqual({ label: 'Ядро: работает', tone: 'success' });
  });

  it('AppearanceSection и ThemeQuickToggle управляют темами с клавиатуры и кликом', () => {
    const onChange = vi.fn();
    render(
      <>
        <AppearanceSection theme="mattermost" onChange={onChange} statusText="Тема сохранена" />
        <ThemeQuickToggle theme="mattermost" onChange={onChange} />
      </>,
    );
    const mmCard = screen.getByTestId('theme-option-mattermost');
    expect(mmCard.getAttribute('aria-checked')).toBe('true');
    fireEvent.keyDown(mmCard, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledWith('sber-corporate');

    fireEvent.click(screen.getByTestId('theme-toggle-sber'));
    expect(onChange).toHaveBeenCalledWith('sber-corporate');
    expect(screen.getByTestId('theme-status').textContent).toBe('Тема сохранена');
  });

  it('DraftComposer сохраняет черновик локально и копирует при открытии MM без отправки в API', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const openExternalSafe = vi.fn().mockResolvedValue({ ok: true });
    Object.assign(navigator, { clipboard: { writeText } });
    (window as unknown as { mostiq?: unknown }).mostiq = { openExternalSafe };

    render(<DraftComposer threadId="t-42" mmUrl="https://mm.example.test" />);
    const input = screen.getByTestId('draft-composer-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Ответил по сборке' } });
    expect(localStorage.getItem('mostiq_draft_t-42')).toBe('Ответил по сборке');

    fireEvent.click(screen.getByTestId('draft-copy-open-btn'));
    await waitFor(() => expect(screen.getByTestId('draft-status').textContent).toContain('Черновик скопирован'));
    expect(writeText).toHaveBeenCalledWith('Ответил по сборке');
    expect(openExternalSafe).toHaveBeenCalledWith('https://mm.example.test/_redirect/pl/t-42');
  });
});
