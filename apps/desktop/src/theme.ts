export type UiTheme = 'mattermost' | 'sber';

export const DEFAULT_UI_THEME: UiTheme = 'mattermost';
export const THEME_STORAGE_KEY = 'mostiq_theme';

/** Normalizes an arbitrary theme value to a supported UiTheme. */
export function normalizeTheme(value: unknown): UiTheme {
  return value === 'sber' ? 'sber' : DEFAULT_UI_THEME;
}

/** Reads the cached theme from localStorage without throwing on storage restrictions. */
export function readCachedTheme(): UiTheme | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return raw === 'mattermost' || raw === 'sber' ? raw : null;
  } catch {
    return null;
  }
}

/** Persists the active theme into localStorage for first-frame FOUC prevention. */
export function cacheTheme(theme: UiTheme): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(THEME_STORAGE_KEY, normalizeTheme(theme));
  } catch {
    // Ignore storage quota or privacy mode errors.
  }
}

/** Applies the normalized theme to document.documentElement.dataset.theme. */
export function applyTheme(theme: UiTheme): UiTheme {
  const normalized = normalizeTheme(theme);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = normalized;
  }
  return normalized;
}

/** Synchronously applies the cached or default theme before the first render. */
export function initFirstFrameTheme(): UiTheme {
  return applyTheme(readCachedTheme() ?? DEFAULT_UI_THEME);
}
