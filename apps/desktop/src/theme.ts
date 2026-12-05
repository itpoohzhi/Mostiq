import uiPresets from '../../../packages/mostiq-core/src/ui-presets.json';
import { isRailOverrideAllowed } from './lib/railOverrideGuard';

export type UiTheme = 'mattermost-denim' | 'mattermost-quartz' | 'mattermost-onyx' | 'sber-corporate' | 'telegram-classic';
export type UiThemeInput = UiTheme | 'mattermost' | 'sber';
export type MessageLayout = 'compact_slack' | 'card_top';
/** Режим обоев ленты: серый пастельный спектр, пастель темы или без рисунка. */
export type WallpaperMode = 'gray' | 'theme' | 'sage' | 'sand' | 'lavender' | 'sky' | 'off';
const WALLPAPER_MODES: readonly WallpaperMode[] = uiPresets.wallpaperModes as readonly WallpaperMode[];
export const DEFAULT_UI_THEME = uiPresets.defaultPresetId as UiTheme;
export const THEME_STORAGE_KEY = 'mostiq_theme';
export const APPEARANCE_STORAGE_KEY = 'mostiq_appearance';

export interface AppearanceInput {
  sidebar_mode?: unknown;
  feed_style?: unknown;
  density?: unknown;
  bubble_radius?: unknown;
  bubble_tails?: unknown;
  contrast?: unknown;
  message_layout?: unknown;
  bot_collapse?: unknown;
  wallpaper_mode?: unknown;
  overrides?: unknown;
}
type OverrideKeysRef = { current: Set<string> | null } | Set<string>;
const lengthRanges: Record<string, readonly number[]> = uiPresets.overrideWhitelist.lengths;
const overrideKeys = [...uiPresets.overrideWhitelist.colors, ...Object.keys(lengthRanges)];
const invalidOverrideValue = /\\|\/\*|\*\/|['"`;{}]|var\(|url\(|expression/i;

function resolveTheme(value: unknown): UiTheme | null {
  if (typeof value !== 'string') return null;
  if (uiPresets.presets.some((preset) => preset.id === value)) return value as UiTheme;
  const aliases = uiPresets.legacyAliasMap as Record<string, string>;
  const canonical = Object.hasOwn(aliases, value) ? aliases[value] : null;
  return canonical && uiPresets.presets.some((preset) => preset.id === canonical) ? canonical as UiTheme : null;
}

/** Maps canonical ids and legacy aliases to a preset, falling back to the JSON default. */
export function normalizeTheme(value: unknown): UiTheme {
  return resolveTheme(value) ?? DEFAULT_UI_THEME;
}

function validatedOverrides(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [key, raw] of Object.entries(value)) {
    if (!overrideKeys.includes(key) || typeof raw !== 'string') continue;
    const normalized = raw.trim();
    if (!normalized || normalized.length > 64 || !/^[\x20-\x7e]+$/.test(normalized) || invalidOverrideValue.test(normalized) || !isRailOverrideAllowed(key, normalized)) continue;
    const range = lengthRanges[key];
    if (!range) {
      result[key] = normalized.toLowerCase();
      continue;
    }
    const match = /^(\d{1,3})px$/.exec(normalized);
    const amount = match ? Number(match[1]) : NaN;
    if (amount >= range[0] && amount <= range[1]) result[key] = `${amount}px`;
  }
  return result;
}

/** Applies a complete appearance snapshot exclusively to the root element. */
export function applyAppearance(theme: UiThemeInput, appearance?: AppearanceInput | null, prevOverrideKeysRef?: OverrideKeysRef): UiTheme {
  const normalized = normalizeTheme(theme);
  if (typeof document === 'undefined' || !document.documentElement) return normalized;
  const preset = uiPresets.presets.find((item) => item.id === normalized) ?? uiPresets.presets[0];
  const source = appearance && typeof appearance === 'object' && !Array.isArray(appearance) ? appearance : {};
  const bundle = preset.bundle;
  const pick = (value: unknown, choices: readonly string[], fallback: string) => (
    typeof value === 'string' && choices.includes(value) ? value : fallback
  );
  const { dataset, style } = document.documentElement;
  dataset.theme = normalized;
  dataset.sidebar = pick(source.sidebar_mode, uiPresets.sidebarModes, bundle.sidebar_mode);
  dataset.feed = pick(source.feed_style, uiPresets.feedStyles, bundle.feed_style);
  dataset.density = pick(source.density, uiPresets.densities, bundle.density);
  dataset.bubbleRadius = pick(source.bubble_radius, uiPresets.bubbleRadii, bundle.bubble_radius);
  dataset.bubbleTail = String(typeof source.bubble_tails === 'boolean' ? source.bubble_tails : bundle.bubble_tails);
  dataset.contrast = pick(source.contrast, uiPresets.contrasts, bundle.contrast);
  dataset.messageLayout = pick(source.message_layout, uiPresets.messageLayouts, bundle.message_layout);
  dataset.wallpaper = pick(source.wallpaper_mode, WALLPAPER_MODES, 'gray');
  const previous = prevOverrideKeysRef instanceof Set ? prevOverrideKeysRef : prevOverrideKeysRef?.current;
  for (const key of new Set([...overrideKeys, ...(previous ?? [])])) style.removeProperty(key);
  previous?.clear();
  for (const [key, value] of Object.entries(validatedOverrides(source.overrides))) {
    style.setProperty(key, value);
    previous?.add(key);
  }
  return normalized;
}

export function applyTheme(theme: UiThemeInput): UiTheme {
  return applyAppearance(theme);
}

export function readCachedTheme(): UiTheme | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return resolveTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function cacheTheme(theme: UiThemeInput): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalizeTheme(theme));
    }
  } catch {
    // Storage may be unavailable in privacy mode.
  }
}

function readCachedAppearance(): { theme: unknown; appearance: AppearanceInput } | null {
  try {
    const raw = window.localStorage?.getItem(APPEARANCE_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return { theme: record.theme, appearance: (record.appearance ?? record) as AppearanceInput };
  } catch {
    return null;
  }
}

/** Uses the full cached appearance first, then the legacy theme key. */
export function initFirstFrameTheme(): UiTheme {
  const cached = readCachedAppearance();
  const legacy = readCachedTheme();
  return cached
    ? applyAppearance(normalizeTheme(cached.theme ?? legacy), cached.appearance)
    : applyTheme(legacy ?? DEFAULT_UI_THEME);
}
