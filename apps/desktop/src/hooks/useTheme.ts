import { useCallback } from 'react';
import { normalizeTheme, type UiThemeInput } from '../theme';
import { toLegacyTheme, useUiSettings } from './useUiSettings';

export interface UseThemeResult {
  theme: UiThemeInput;
  saving: boolean;
  statusText: string | null;
  setTheme: (next: UiThemeInput) => Promise<void>;
}

/** Backward-compatible theme hook delegating state, DOM sync, and SSE to useUiSettings. */
export function useTheme(coreReady: boolean): UseThemeResult {
  const { theme, saving, statusText, setPreset } = useUiSettings(coreReady, { legacyThemeDom: true });
  const setTheme = useCallback((next: UiThemeInput) => setPreset(normalizeTheme(next)), [setPreset]);
  return {
    theme: toLegacyTheme(theme),
    saving,
    statusText,
    setTheme,
  };
}
