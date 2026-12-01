import { useCallback } from 'react';
import { normalizeTheme, type UiTheme } from '../theme';
import { toLegacyTheme, useUiSettings } from './useUiSettings';

export interface UseThemeResult {
  theme: UiTheme;
  saving: boolean;
  statusText: string | null;
  setTheme: (next: UiTheme) => Promise<void>;
}

/** Backward-compatible theme hook delegating state, DOM sync, and SSE to useUiSettings. */
export function useTheme(coreReady: boolean): UseThemeResult {
  const { theme, saving, statusText, setPreset } = useUiSettings(coreReady, { legacyThemeDom: true });
  const setTheme = useCallback((next: UiTheme) => setPreset(normalizeTheme(next)), [setPreset]);
  return {
    theme: toLegacyTheme(theme),
    saving,
    statusText,
    setTheme,
  };
}
