import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import uiPresets from '../../../../packages/mostiq-core/src/ui-presets.json';
import { subscribeEvents } from '../api/client';
import { fetchUiSettingsV2, updateUiSettingsV2, type UiSettingsV2Patch } from '../api/settings';
import type { BubbleRadius, ContrastMode, CoreEvent, FeedStyle, MessageLayout, SidebarMode, UiAppearance, UiDensity } from '../api/types';
import { cacheTheme, normalizeTheme, readCachedTheme, type UiThemeInput, type WallpaperMode } from '../theme';

const APPEARANCE_KEY = 'mostiq_appearance';
const POLL_MS = 30_000;
const SAVED_STATUS = 'Тема сохранена';
const QUEUED_STATUS = 'Тема применена локально. Сохранится при восстановлении связи';
const LEGACY_MSG = 'Устаревшая версия ядра: расширенные настройки оформления недоступны';
const WHITELIST_KEYS = [...uiPresets.overrideWhitelist.colors, ...Object.keys(uiPresets.overrideWhitelist.lengths)];
const SPACING_OVERRIDE_KEYS = ['--feed-gap', '--group-gap', '--bubble-pad-y', '--bubble-pad-x'] as const;
const CLIENT_ERRORS = new Set(['OVERRIDE_CONTRAST_LOW', 'SETTING_SECRET_FORBIDDEN', 'OVERRIDE_KEY_FORBIDDEN', 'OVERRIDE_VALUE_INVALID', 'INVALID_APPEARANCE', 'INVALID_THEME', 'UNKNOWN_SCHEMA', 'degraded_legacy_core']);

interface UiSnapshot { theme: string; appearance: UiAppearance }
interface PendingPatch { patch: UiSettingsV2Patch; expectV2: boolean }
interface UiRefs { current: UiSnapshot; confirmed: UiSnapshot; pending: PendingPatch | null; localOverride: boolean; requestSeq: number; rev: number; mounted: boolean; appliedOverrides: Set<string> }
export interface UseUiSettingsOptions { legacyThemeDom?: boolean }
export interface UseUiSettingsResult {
  theme: string; appearance: UiAppearance; saving: boolean; statusText: string | null; degradedLegacyCore: boolean; errorText: string | null;
  setPreset: (presetId: string) => Promise<void>; updateAppearance: (patch: Partial<UiAppearance>) => Promise<void>;
  setOverride: (key: string, value: string | null) => Promise<void>; resetToPreset: () => Promise<void>;
}

const resolvePreset = (value: unknown) => {
  const id = typeof value === 'string' ? (uiPresets.presets.some((p) => p.id === value) ? value : (uiPresets.legacyAliasMap as Record<string, string>)[value]) : undefined;
  return uiPresets.presets.find((p) => p.id === id) ?? uiPresets.presets[0];
};
export const toLegacyTheme = (presetId: string): UiThemeInput => (resolvePreset(presetId).legacyAlias === 'sber' ? 'sber' : 'mattermost');
const pick = <T extends string>(v: unknown, list: readonly string[], fb: T): T => (typeof v === 'string' && list.includes(v) ? v as T : fb);

function normalizeAppearance(raw: unknown, presetId: string): UiAppearance {
  const base = resolvePreset(presetId).bundle;
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const rawOv = src.overrides && typeof src.overrides === 'object' && !Array.isArray(src.overrides) ? src.overrides as Record<string, unknown> : {};
  const overrides: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawOv)) if (k.startsWith('--') && typeof v === 'string' && v.trim()) overrides[k] = v.trim();
  return {
    sidebar_mode: pick<SidebarMode>(src.sidebar_mode, uiPresets.sidebarModes, base.sidebar_mode as SidebarMode),
    feed_style: pick<FeedStyle>(src.feed_style, uiPresets.feedStyles, base.feed_style as FeedStyle),
    density: pick<UiDensity>(src.density, uiPresets.densities, base.density as UiDensity),
    bubble_radius: pick<BubbleRadius>(src.bubble_radius, uiPresets.bubbleRadii, base.bubble_radius as BubbleRadius),
    bubble_tails: typeof src.bubble_tails === 'boolean' ? src.bubble_tails : base.bubble_tails,
    contrast: pick<ContrastMode>(src.contrast, uiPresets.contrasts, base.contrast as ContrastMode),
    message_layout: pick<MessageLayout>(src.message_layout, uiPresets.messageLayouts, ((base as Record<string, unknown>).message_layout as string ?? 'compact_slack') as MessageLayout),
    bot_collapse: typeof src.bot_collapse === 'boolean' ? src.bot_collapse : Boolean((base as Record<string, unknown>).bot_collapse ?? true),
    wallpaper_mode: pick<WallpaperMode>(src.wallpaper_mode, uiPresets.wallpaperModes, ((base as Record<string, unknown>).wallpaper_mode as string ?? 'gray') as WallpaperMode),
    overrides,
  };
}
const toSnapshot = (s: { theme?: unknown; appearance?: unknown }): UiSnapshot => { const theme = resolvePreset(s.theme).id; return { theme, appearance: normalizeAppearance(s.appearance, theme) }; };

function readCachedUiState(): UiSnapshot {
  try {
    const raw = typeof window !== 'undefined' && window.localStorage ? window.localStorage.getItem(APPEARANCE_KEY) : null;
    const parsed = raw ? JSON.parse(raw) as Record<string, unknown> : null;
    if (parsed && typeof parsed === 'object') return toSnapshot({ theme: parsed.theme ?? readCachedTheme(), appearance: parsed.appearance ?? parsed });
  } catch { /* ignore storage errors */ }
  return toSnapshot({ theme: readCachedTheme() ?? uiPresets.defaultPresetId });
}
function cacheUiState(snap: UiSnapshot): void {
  try { window.localStorage?.setItem(APPEARANCE_KEY, JSON.stringify({ schema_version: 2, ...snap })); } catch { /* ignore */ }
  cacheTheme(toLegacyTheme(snap.theme));
}

function applyAppearanceToDom(snap: UiSnapshot, applied: Set<string>, legacyThemeDom: boolean): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const { dataset, style } = document.documentElement;
  const { appearance } = snap;
  dataset.theme = legacyThemeDom ? toLegacyTheme(snap.theme) : snap.theme;
  dataset.sidebar = appearance.sidebar_mode;
  dataset.feed = appearance.feed_style;
  dataset.density = appearance.density;
  dataset.bubbleRadius = appearance.bubble_radius;
  dataset.contrast = appearance.contrast;
  dataset.bubbleTail = String(appearance.bubble_tails);
  dataset.messageLayout = appearance.message_layout ?? 'compact_slack';
  dataset.botCollapse = String(appearance.bot_collapse ?? true);
  dataset.wallpaper = appearance.wallpaper_mode ?? 'gray';
  for (const k of new Set([...applied, ...WHITELIST_KEYS])) if (!Object.hasOwn(appearance.overrides, k)) style.removeProperty(k);
  applied.clear();
  for (const [k, v] of Object.entries(appearance.overrides)) if (k.startsWith('--') && v) { style.setProperty(k, v); applied.add(k); }
}

function parseClientError(err: unknown): string | null {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  let code = '', msg = '';
  const idx = raw.indexOf('{');
  if (idx >= 0) { try { const p = JSON.parse(raw.slice(idx)); code = p?.error?.code ?? p?.code ?? ''; msg = p?.error?.message ?? p?.message ?? ''; } catch { /* ignore */ } }
  if (!code) for (const c of CLIENT_ERRORS) if (raw.includes(c)) { code = c; break; }
  if (!code && !raw.includes('Core 400')) return null;
  if (code === 'OVERRIDE_CONTRAST_LOW') return msg ? `Низкий контраст: ${msg}` : 'Переопределение цвета отклонено: недостаточный контраст';
  if (code === 'SETTING_SECRET_FORBIDDEN') return msg ? `Запрещённое значение: ${msg}` : 'Поле настроек содержит запрещённый маркер секрета';
  if (code === 'degraded_legacy_core') return LEGACY_MSG;
  return msg || `Настройка отклонена (${code || '400'})`;
}

/** Manages v2 UI appearance presets, knobs, validated overrides, SSE sync, and fallback polling. */
export function useUiSettings(coreReady: boolean, options?: UseUiSettingsOptions): UseUiSettingsResult {
  const legacyThemeDom = Boolean(options?.legacyThemeDom);
  const [state, setState] = useState<UiSnapshot>(readCachedUiState);
  const [saving, setSaving] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [degradedLegacyCore, setDegradedLegacyCore] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const refs = useRef<UiRefs>({ current: state, confirmed: state, pending: null, localOverride: false, requestSeq: 0, rev: 0, mounted: true, appliedOverrides: new Set() }).current;

  useEffect(() => { refs.mounted = true; return () => { refs.mounted = false; }; }, [refs]);
  useLayoutEffect(() => { applyAppearanceToDom(state, refs.appliedOverrides, legacyThemeDom); }, [state, refs, legacyThemeDom]);
  const commit = useCallback((next: UiSnapshot) => { refs.current = next; setState(next); cacheUiState(next); }, [refs]);

  const persistPatch = useCallback(async (item: PendingPatch, reqId: number, rollback: UiSnapshot) => {
    if (!coreReady) { refs.pending = item; setStatusText(QUEUED_STATUS); setSaving(false); return; }
    try {
      const res = await updateUiSettingsV2(item.patch);
      if (!refs.mounted || refs.requestSeq !== reqId) return;
      setDegradedLegacyCore(res.degraded_legacy_core);
      if (res.degraded_legacy_core && item.expectV2) { refs.pending = null; commit(rollback); setStatusText(null); setErrorText(LEGACY_MSG); return; }
      if (typeof res.rev === 'number') refs.rev = res.rev;
      const synced = toSnapshot(res.settings);
      refs.pending = null; refs.confirmed = synced; commit(synced);
      setErrorText(res.degraded_legacy_core ? LEGACY_MSG : null); setStatusText(SAVED_STATUS);
    } catch (err) {
      if (!refs.mounted || refs.requestSeq !== reqId) return;
      const clientMsg = parseClientError(err);
      if (clientMsg) { refs.pending = null; commit(rollback); setStatusText(null); setErrorText(clientMsg); }
      else { refs.pending = item; setErrorText(null); setStatusText(QUEUED_STATUS); }
    } finally { if (refs.mounted && refs.requestSeq === reqId) setSaving(false); }
  }, [coreReady, refs, commit]);

  const applyAndSync = useCallback(async (next: UiSnapshot, patch: UiSettingsV2Patch, expectV2: boolean) => {
    const rollback = refs.pending ? refs.confirmed : refs.current;
    const item: PendingPatch = { patch, expectV2 };
    refs.localOverride = true; refs.pending = item; commit(next); setSaving(true); setErrorText(null);
    await persistPatch(item, ++refs.requestSeq, rollback);
  }, [refs, commit, persistPatch]);

  useEffect(() => {
    if (!coreReady) return;
    if (refs.pending) { setSaving(true); void persistPatch(refs.pending, ++refs.requestSeq, refs.confirmed); return; }
    let alive = true;
    const applyFetched = (res: Awaited<ReturnType<typeof fetchUiSettingsV2>>, isPoll: boolean) => {
      if (!alive || !refs.mounted || refs.pending || (!isPoll && refs.localOverride)) return;
      if (typeof res.rev === 'number' && res.rev < refs.rev) return;
      if (typeof res.rev === 'number') refs.rev = res.rev;
      setDegradedLegacyCore(res.degraded_legacy_core); setErrorText(res.degraded_legacy_core ? LEGACY_MSG : null);
      const fetched = toSnapshot(res.settings); refs.confirmed = fetched; commit(fetched);
    };
    void fetchUiSettingsV2().then((res) => applyFetched(res, false)).catch(() => {});
    const timer = !(typeof window !== 'undefined' && window.mmApi) && typeof EventSource === 'undefined'
      ? setInterval(() => { if (!refs.pending) void fetchUiSettingsV2().then((res) => applyFetched(res, true)).catch(() => {}); }, POLL_MS) : null;
    return () => { alive = false; if (timer) clearInterval(timer); };
  }, [coreReady, refs, persistPatch, commit]);

  useEffect(() => subscribeEvents((ev: CoreEvent) => {
    if (!ev || ev.type !== 'settings.updated' || refs.pending !== null || !ev.settings || typeof ev.settings !== 'object') return;
    if (ev.scope === 'ui_v2') {
      if (typeof ev.rev === 'number' && ev.rev < refs.rev) return;
      if (typeof ev.rev === 'number') refs.rev = ev.rev;
      const next = toSnapshot(ev.settings as { theme?: unknown; appearance?: unknown });
      refs.confirmed = next; setDegradedLegacyCore(false); setErrorText(null); commit(next);
    } else if (ev.scope === 'ui') {
      const rawTheme = (ev.settings as { theme?: unknown }).theme;
      if (rawTheme === undefined || rawTheme === null) return;
      const nextTheme = resolvePreset(normalizeTheme(rawTheme)).id;
      const prev = refs.current;
      const next: UiSnapshot = { theme: nextTheme, appearance: { ...prev.appearance, overrides: nextTheme === prev.theme ? prev.appearance.overrides : {} } };
      refs.confirmed = next; commit(next);
    }
  }), [refs, commit]);

  const setPreset = useCallback((presetId: string) => {
    const nextTheme = resolvePreset(presetId).id;
    const changed = nextTheme !== refs.current.theme;
    const next: UiSnapshot = { theme: nextTheme, appearance: { ...refs.current.appearance, overrides: changed ? {} : refs.current.appearance.overrides } };
    return applyAndSync(next, changed ? { theme: nextTheme, appearance: { overrides: {} } } : { theme: nextTheme }, false);
  }, [refs, applyAndSync]);
  const updateAppearance = useCallback((patch: Partial<UiAppearance>) => {
    const nextOverrides = { ...refs.current.appearance.overrides };
    const densityChanged = patch.density !== undefined && patch.density !== refs.current.appearance.density;
    if (densityChanged && patch.overrides === undefined) {
      for (const sk of SPACING_OVERRIDE_KEYS) delete nextOverrides[sk];
    }
    const nextApp = normalizeAppearance({
      ...refs.current.appearance,
      ...patch,
      overrides: patch.overrides ?? nextOverrides,
    }, refs.current.theme);
    const wirePatch = densityChanged && patch.overrides === undefined
      ? { ...patch, overrides: nextOverrides }
      : patch;
    return applyAndSync({ theme: refs.current.theme, appearance: nextApp }, { theme: refs.current.theme, appearance: wirePatch }, true);
  }, [refs, applyAndSync]);
  const setOverride = useCallback((key: string, value: string | null) => {
    const overrides = { ...refs.current.appearance.overrides };
    if (value === null || !value.trim()) delete overrides[key]; else overrides[key] = value.trim();
    return applyAndSync({ theme: refs.current.theme, appearance: { ...refs.current.appearance, overrides } }, { appearance: { overrides } }, true);
  }, [refs, applyAndSync]);
  const resetToPreset = useCallback(() => {
    const preset = resolvePreset(refs.current.theme);
    const nextApp = normalizeAppearance(preset.bundle, preset.id);
    return applyAndSync({ theme: preset.id, appearance: nextApp }, { theme: preset.id, appearance: nextApp }, true);
  }, [refs, applyAndSync]);

  return { theme: state.theme, appearance: state.appearance, saving, statusText, degradedLegacyCore, errorText, setPreset, updateAppearance, setOverride, resetToPreset };
}
