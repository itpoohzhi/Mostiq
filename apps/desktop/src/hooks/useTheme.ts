import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getBridge } from '../api';
import { applyTheme, cacheTheme, DEFAULT_UI_THEME, normalizeTheme, readCachedTheme, type UiTheme } from '../theme';

export interface UseThemeResult {
  theme: UiTheme;
  saving: boolean;
  statusText: string | null;
  setTheme: (next: UiTheme) => Promise<void>;
}

interface ThemeRefs {
  pending: UiTheme | null;
  localOverride: boolean;
  requestSeq: number;
  mounted: boolean;
}

const SAVED_STATUS = 'Тема сохранена';
const QUEUED_STATUS = 'Тема применена локально. Сохранится при восстановлении связи';

function extractUiThemeEvent(ev: unknown): UiTheme | null {
  if (!ev || typeof ev !== 'object') return null;
  const event = ev as { type?: unknown; scope?: unknown; settings?: unknown };
  if (event.type !== 'settings.updated' || event.scope !== 'ui') return null;
  if (!event.settings || typeof event.settings !== 'object') return null;
  const rawTheme = (event.settings as { theme?: unknown }).theme;
  return rawTheme === undefined || rawTheme === null ? null : normalizeTheme(rawTheme);
}

function subscribeThemeEvents(refs: ThemeRefs, onApply: (next: UiTheme) => void): () => void {
  const onEvent = (ev: unknown) => {
    const nextTheme = extractUiThemeEvent(ev);
    if (nextTheme && refs.pending === null) onApply(nextTheme);
  };
  const offBridge = getBridge().onEvent(onEvent);
  const w = typeof window !== 'undefined'
    ? (window as unknown as { mostiq?: { onCoreEvent?: (cb: (p: unknown) => void) => () => void } })
    : undefined;
  const offMostiq = w?.mostiq?.onCoreEvent?.(onEvent);
  return () => { offBridge?.(); offMostiq?.(); };
}

async function persistRemoteTheme(
  target: UiTheme,
  reqId: number,
  refs: ThemeRefs,
  setStatusText: (v: string | null) => void,
  setSaving: (v: boolean) => void,
): Promise<void> {
  try {
    await api.updateUiSettings({ theme: target });
    if (refs.pending === target) refs.pending = null;
    if (refs.mounted && refs.requestSeq === reqId) setStatusText(SAVED_STATUS);
  } catch {
    if (refs.requestSeq === reqId) refs.pending = target;
    if (refs.mounted && refs.requestSeq === reqId) setStatusText(QUEUED_STATUS);
  } finally {
    if (refs.mounted && refs.requestSeq === reqId) setSaving(false);
  }
}

function useThemeCoreSync(
  coreReady: boolean,
  refs: ThemeRefs,
  syncRemote: (target: UiTheme, reqId: number) => Promise<void>,
  setSaving: (v: boolean) => void,
  onApply: (next: UiTheme) => void,
): void {
  useEffect(() => {
    if (!coreReady) return;
    if (refs.pending) {
      setSaving(true);
      void syncRemote(refs.pending, ++refs.requestSeq);
      return;
    }
    let alive = true;
    void api.getUiSettings().then((res) => {
      if (!alive || refs.localOverride || refs.pending) return;
      if (res && typeof res.theme !== 'undefined') onApply(res.theme);
    }).catch(() => {});
    return () => { alive = false; };
  }, [coreReady, refs, syncRemote, setSaving, onApply]);
}

/** Manages UI theme state, optimistic persistence, offline retry queue, and SSE sync. */
export function useTheme(coreReady: boolean): UseThemeResult {
  const [theme, setThemeState] = useState<UiTheme>(() => applyTheme(readCachedTheme() ?? DEFAULT_UI_THEME));
  const [saving, setSaving] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const refs = useRef<ThemeRefs>({ pending: null, localOverride: false, requestSeq: 0, mounted: true }).current;

  useEffect(() => {
    refs.mounted = true;
    return () => { refs.mounted = false; };
  }, [refs]);

  const applyAndCache = useCallback((next: UiTheme): UiTheme => {
    const normalized = applyTheme(next);
    setThemeState(normalized);
    cacheTheme(normalized);
    return normalized;
  }, []);

  const syncRemote = useCallback(
    (target: UiTheme, reqId: number) => persistRemoteTheme(target, reqId, refs, setStatusText, setSaving),
    [refs],
  );

  const setTheme = useCallback(async (next: UiTheme): Promise<void> => {
    const normalized = applyAndCache(next);
    refs.localOverride = true;
    refs.pending = normalized;
    setSaving(true);
    await syncRemote(normalized, ++refs.requestSeq);
  }, [applyAndCache, refs, syncRemote]);

  useThemeCoreSync(coreReady, refs, syncRemote, setSaving, applyAndCache);
  useEffect(() => subscribeThemeEvents(refs, applyAndCache), [refs, applyAndCache]);

  return { theme, saving, statusText, setTheme };
}
