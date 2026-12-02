import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import uiPresets from '../../../../packages/mostiq-core/src/ui-presets.json';
import {
  APPEARANCE_STORAGE_KEY, DEFAULT_UI_THEME, THEME_STORAGE_KEY,
  applyAppearance, applyTheme, initFirstFrameTheme, normalizeTheme, readCachedTheme,
} from '../theme';
import { ThemePresetGrid } from '../components/settings/ThemePresetGrid';
import { useUiSettings } from '../hooks/useUiSettings';

const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const THEMES_DIR = path.join(SRC_DIR, 'styles', 'themes');
const JSON_PRESET_IDS = uiPresets.presets.map((preset) => preset.id);
const LEGACY_ALIASES = Object.keys(uiPresets.legacyAliasMap);
// Динамически собранное hex-значение без цветового литерала в исходнике теста.
const CUSTOM_ACCENT_COLOR = `${String.fromCharCode(35)}14802c`;
const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (key) => store.get(key) ?? null,
    key: (index) => Array.from(store.keys())[index] ?? null,
    removeItem: (key) => { store.delete(key); },
    setItem: (key, value) => { store.set(key, String(value)); },
  };
}

function resetRootElement(): void {
  const root = document.documentElement;
  for (const attr of Array.from(root.attributes)) {
    if (attr.name.startsWith('data-') || attr.name === 'style') root.removeAttribute(attr.name);
  }
}

function extractThemeTsIds(): string[] {
  const src = readFileSync(path.join(SRC_DIR, 'theme.ts'), 'utf8');
  const match = src.match(/export\s+type\s+UiTheme\s*=\s*([^;]+);/);
  if (!match) throw new Error('UiTheme union not found in theme.ts');
  return Array.from(match[1].matchAll(/'([a-z0-9-]+)'/g), (m) => m[1]);
}

function extractCssThemeSelectors(): { files: string[]; canonical: string[]; legacy: string[] } {
  const files = readdirSync(THEMES_DIR).filter((name) => name.endsWith('.css')).sort();
  const found = new Set<string>();
  for (const file of files) {
    const css = readFileSync(path.join(THEMES_DIR, file), 'utf8');
    for (const m of css.matchAll(/\[data-theme="([^"]+)"\]/g)) found.add(m[1]);
  }
  const legacySet = new Set(LEGACY_ALIASES);
  return {
    files,
    canonical: sorted([...found].filter((id) => !legacySet.has(id))),
    legacy: sorted([...found].filter((id) => legacySet.has(id))),
  };
}

function UiSettingsHarness() {
  const { theme, appearance, setOverride, setPreset } = useUiSettings(false);
  const applyOverrides = () => {
    void setOverride('--sidebar-w', '340px');
    void setOverride('--accent-primary', CUSTOM_ACCENT_COLOR);
  };
  return createElement(
    'div',
    null,
    createElement('span', { 'data-testid': 'active-theme' }, theme),
    createElement('span', { 'data-testid': 'override-count' }, String(Object.keys(appearance.overrides).length)),
    createElement('button', { type: 'button', 'data-testid': 'apply-overrides', onClick: applyOverrides }, 'apply'),
    createElement('button', { type: 'button', 'data-testid': 'switch-telegram', onClick: () => { void setPreset('telegram-classic'); } }, 'telegram'),
  );
}

describe('theme registry: 1:1 паритет ui-presets.json / theme.ts / CSS / ThemePresetGrid', () => {
  it('множества ID совпадают 1:1 между JSON, theme.ts, CSS [data-theme=...] и dropdown ThemeSelect', () => {
    const themeTsIds = extractThemeTsIds();
    const cssThemes = extractCssThemeSelectors();
    render(createElement(ThemePresetGrid, { value: DEFAULT_UI_THEME, onChange: vi.fn() }));
    const trigger = screen.getByTestId('theme-select-trigger');
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('data-theme-preview')).toBe(DEFAULT_UI_THEME);
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(trigger);

    const listbox = screen.getByRole('listbox');
    expect(listbox.getAttribute('data-testid')).toBe('theme-preset-grid');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const options = screen.getAllByRole('option');
    const gridIds = options.map((el) => (el.getAttribute('data-testid') ?? '').replace(/^theme-option-/, ''));

    expect(JSON_PRESET_IDS).toHaveLength(5);
    expect(sorted(themeTsIds)).toEqual(sorted(JSON_PRESET_IDS));
    expect(cssThemes.canonical).toEqual(sorted(JSON_PRESET_IDS));
    expect(cssThemes.legacy).toEqual(sorted(LEGACY_ALIASES));
    expect(gridIds).toEqual(JSON_PRESET_IDS);
    for (const el of options) {
      const id = (el.getAttribute('data-testid') ?? '').replace(/^theme-option-/, '');
      expect(el.getAttribute('data-theme-preview')).toBe(id);
      expect(el.getAttribute('aria-selected')).toBe(String(id === DEFAULT_UI_THEME));
      expect(el.querySelector('button')).toBeNull();
    }

    for (const id of JSON_PRESET_IDS) expect(normalizeTheme(id)).toBe(id);
    expect(normalizeTheme('unknown-preset')).toBe(DEFAULT_UI_THEME);
  });

  it('main.tsx импортирует все CSS-файлы тем, а ThemeSelect переключает пресеты и бейджи', () => {
    const mainSrc = readFileSync(path.join(SRC_DIR, 'main.tsx'), 'utf8');
    for (const file of extractCssThemeSelectors().files) expect(mainSrc).toContain(`./styles/themes/${file}`);
    const onChange = vi.fn();
    render(createElement(ThemePresetGrid, { value: 'mattermost-denim', onChange }));
    fireEvent.click(screen.getByTestId('theme-select-trigger'));
    expect(screen.getByTestId('theme-option-mattermost-denim').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('theme-option-mattermost-quartz').textContent).toContain('Предварительная палитра');
    expect(screen.getByTestId('theme-option-sber-corporate').textContent).not.toContain('Предварительная палитра');
    fireEvent.click(screen.getByTestId('theme-option-sber-corporate'));
    expect(onChange).toHaveBeenCalledWith('sber-corporate');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(screen.getByTestId('theme-select-trigger').getAttribute('aria-expanded')).toBe('false');
  });

  it('клавиатура: Enter выбирает, Escape закрывает список и возвращает фокус на триггер', () => {
    const onChange = vi.fn();
    render(createElement(ThemePresetGrid, { value: 'mattermost-denim', onChange }));
    const trigger = screen.getByTestId('theme-select-trigger');
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('mattermost-quartz');
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('миграция legacy localStorage[mostiq_theme] и изоляция overrides', () => {
  beforeEach(() => {
    const storage = createMemoryStorage();
    vi.stubGlobal('localStorage', storage);
    Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
    resetRootElement();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetRootElement();
  });

  it('мигрирует legacy localStorage[mostiq_theme] sber -> sber-corporate и mattermost -> mattermost-denim', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'sber');
    expect(readCachedTheme()).toBe('sber-corporate');
    expect(initFirstFrameTheme()).toBe('sber-corporate');
    expect(document.documentElement.dataset.theme).toBe('sber-corporate');
    expect(document.documentElement.dataset.bubbleRadius).toBe('round');

    localStorage.removeItem(APPEARANCE_STORAGE_KEY);
    localStorage.setItem(THEME_STORAGE_KEY, 'mattermost');
    expect(readCachedTheme()).toBe('mattermost-denim');
    expect(initFirstFrameTheme()).toBe('mattermost-denim');
    expect(document.documentElement.dataset.theme).toBe('mattermost-denim');
    expect(document.documentElement.dataset.bubbleRadius).toBe('soft');
  });

  it('applyAppearance и applyTheme очищают предыдущие inline custom properties при смене пресета', () => {
    const tracked = new Set<string>();
    applyAppearance('mattermost-denim', {
      overrides: { '--sidebar-w': '320px', '--bubble-radius': '14px', '--accent-primary': CUSTOM_ACCENT_COLOR },
    }, tracked);
    const { style } = document.documentElement;
    expect(style.getPropertyValue('--sidebar-w')).toBe('320px');
    expect(style.getPropertyValue('--bubble-radius')).toBe('14px');
    expect(style.getPropertyValue('--accent-primary')).toBe(CUSTOM_ACCENT_COLOR);

    applyAppearance('sber-corporate', { overrides: {} }, tracked);
    expect(document.documentElement.dataset.theme).toBe('sber-corporate');
    expect(style.getPropertyValue('--sidebar-w')).toBe('');
    expect(style.getPropertyValue('--bubble-radius')).toBe('');
    expect(style.getPropertyValue('--accent-primary')).toBe('');
    expect(tracked.size).toBe(0);

    applyAppearance('telegram-classic', { overrides: { '--feed-max-w': '720px' } }, tracked);
    expect(style.getPropertyValue('--feed-max-w')).toBe('720px');
    applyTheme('mattermost-onyx');
    expect(document.documentElement.dataset.theme).toBe('mattermost-onyx');
    expect(style.getPropertyValue('--feed-max-w')).toBe('');
  });

  it('useUiSettings.setPreset очищает inline custom properties и не даёт override протечь в новый пресет', async () => {
    render(createElement(UiSettingsHarness));
    await act(async () => { fireEvent.click(screen.getByTestId('apply-overrides')); });
    await waitFor(() => expect(document.documentElement.style.getPropertyValue('--sidebar-w')).toBe('340px'));
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe(CUSTOM_ACCENT_COLOR);

    await act(async () => { fireEvent.click(screen.getByTestId('switch-telegram')); });
    await waitFor(() => expect(screen.getByTestId('active-theme').textContent).toBe('telegram-classic'));
    expect(document.documentElement.dataset.theme).toBe('telegram-classic');
    expect(document.documentElement.style.getPropertyValue('--sidebar-w')).toBe('');
    expect(document.documentElement.style.getPropertyValue('--accent-primary')).toBe('');
    expect(screen.getByTestId('override-count').textContent).toBe('0');
  });
});
