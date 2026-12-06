// Персистентные настройки темы UI в app_settings (строго без секретов).
// v1-контракт сохранён; v2 добавляет пресеты, appearance-ручки и монотонный rev.
import { getSetting, setSetting, withTransaction } from './db.js';
import { fail } from './util.js';
import {
  PRESET_IDS, SIDEBAR_MODES, FEED_STYLES, DENSITIES, BUBBLE_RADII, CONTRASTS, MESSAGE_LAYOUTS, WALLPAPER_MODES,
  isCanonicalPreset, aliasToCanonical, legacyProject, getPreset,
} from './ui-presets.js';
import { OVERRIDES_ENABLED, SPACING_KEYS, sanitizeAndValidateOverrides } from './ui-overrides.js';
import { BURST_WINDOW_MS } from './bursts.js';

export const UI_THEMES = Object.freeze(['mattermost', 'sber']);
export const DEFAULT_UI_THEME = 'mattermost';
export const UI_SETTINGS_KEY = 'ui_settings';
export const UI_APPEARANCE_KEY = 'ui_appearance_v2';

const SECRET_MARKERS = ['token', 'secret', 'password', 'api_key', 'api-key', 'apikey', 'bearer'];
const ROOT_KEYS = ['schema_version', 'theme', 'appearance'];
const APPEARANCE_KEYS = [
  'sidebar_mode', 'feed_style', 'density', 'bubble_radius', 'bubble_tails', 'contrast',
  'message_layout', 'bot_collapse', 'wallpaper_mode', 'overrides',
];
const ENUMS = {
  sidebar_mode: SIDEBAR_MODES, feed_style: FEED_STYLES, density: DENSITIES,
  bubble_radius: BUBBLE_RADII, contrast: CONTRASTS,
};
const SOFT_ENUMS = {
  message_layout: { list: MESSAGE_LAYOUTS, fallback: 'compact_slack' },
  wallpaper_mode: { list: WALLPAPER_MODES, fallback: 'gray' },
};

function badRequest(code, message) {
  const err = fail(400, code, message);
  err.statusCode = 400;
  return err;
}

function hasSecretMarker(text) {
  const low = String(text).toLowerCase();
  return SECRET_MARKERS.some((marker) => low.includes(marker));
}

function assertNoSecretFields(value, isRoot = true) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoSecretFields(item, false);
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    if (hasSecretMarker(key)) {
      throw badRequest('SETTING_SECRET_FORBIDDEN', `Ключ настройки похож на секрет: ${key}`);
    }
    if (typeof val === 'string' && !(isRoot && key === 'theme') && hasSecretMarker(val)) {
      throw badRequest('SETTING_SECRET_FORBIDDEN', `Значение поля ${key} похоже на секрет`);
    }
    if (val && typeof val === 'object') assertNoSecretFields(val, false);
  }
}

export function isValidUiTheme(value) {
  return typeof value === 'string' && UI_THEMES.includes(value);
}

export function normalizeUiTheme(value) {
  return isValidUiTheme(value) ? value : DEFAULT_UI_THEME;
}

export function getUiSettings(db) {
  const raw = getSetting(db, UI_SETTINGS_KEY, null);
  const theme = normalizeUiTheme(raw && typeof raw === 'object' ? raw.theme : raw);
  return { theme };
}

function shapeAppearance(src) {
  const out = {};
  for (const key of APPEARANCE_KEYS) out[key] = src[key];
  return out;
}

function sanitizeOverrides(overrides, theme, density = 'cozy') {
  return sanitizeAndValidateOverrides(overrides, theme, { hasSecretMarker, badRequest, density });
}

// Чтение сохранённого v2: null при отсутствии/поломке (без записей в БД).
function readStoredV2(db) {
  const raw = getSetting(db, UI_APPEARANCE_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !isCanonicalPreset(raw.theme)) return null;
  const app = raw.appearance;
  if (!app || typeof app !== 'object' || Array.isArray(app)) return null;
  for (const [key, list] of Object.entries(ENUMS)) if (!list.includes(app[key])) return null;
  if (typeof app.bubble_tails !== 'boolean') return null;
  const normalized = { ...app };
  for (const [key, spec] of Object.entries(SOFT_ENUMS)) {
    normalized[key] = spec.list.includes(app[key]) ? app[key] : spec.fallback;
  }
  normalized.bot_collapse = typeof app.bot_collapse === 'boolean' ? app.bot_collapse : true;
  let overrides = {};
  try { overrides = sanitizeOverrides(app.overrides, raw.theme); } catch { overrides = {}; }
  const rev = Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0;
  return { theme: raw.theme, appearance: { ...shapeAppearance(normalized), overrides }, rev };
}

export function getUiSettingsV2(db) {
  const legacy = getUiSettings(db).theme;
  const stored = readStoredV2(db);
  let theme = stored ? stored.theme : aliasToCanonical(legacy);
  let appearance = stored ? stored.appearance : { ...getPreset(theme).bundle, overrides: {} };
  if (legacyProject(theme) !== legacy) {
    // Реконсиляция после легаси-записи: тема из v1, ручки сохраняем; overrides не протекают между пресетами.
    theme = aliasToCanonical(legacy);
    let overrides = {};
    try { overrides = sanitizeOverrides(appearance.overrides, theme); } catch { overrides = {}; }
    appearance = { ...appearance, overrides };
  }
  return {
    settings: { schema_version: 2, theme, appearance },
    capabilities: { schema: 2, overrides: OVERRIDES_ENABLED, presets: PRESET_IDS, group_window_ms: BURST_WINDOW_MS },
    rev: stored ? stored.rev : 0,
  };
}

function isV2Patch(patch) {
  return Boolean(patch) && typeof patch === 'object' && !Array.isArray(patch)
    && (patch.schema_version === 2 || Object.hasOwn(patch, 'appearance'));
}

export function updateUiSettings(db, patch = {}, { now } = {}) {
  if (isV2Patch(patch)) return updateUiSettingsV2(db, patch, { now });
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw badRequest('INVALID_THEME', 'Ожидается объект настроек UI');
  }
  assertNoSecretFields(patch, true);
  const hasTheme = Object.hasOwn(patch, 'theme') && patch.theme !== undefined;
  if (hasTheme && !isValidUiTheme(patch.theme)) {
    throw badRequest('INVALID_THEME', `Недопустимая тема UI: ${String(patch.theme)}`);
  }
  const theme = hasTheme ? patch.theme : getUiSettings(db).theme;
  const next = { theme };
  const opts = now === undefined ? undefined : { now };
  withTransaction(db, () => {
    const view = getUiSettingsV2(db);
    const canonical = aliasToCanonical(theme);
    const changed = canonical !== view.settings.theme;
    // Ручки сохраняем; overrides не протекают между пресетами при смене темы.
    const appearance = changed ? { ...view.settings.appearance, overrides: {} } : view.settings.appearance;
    setSetting(db, UI_SETTINGS_KEY, next, opts);
    setSetting(db, UI_APPEARANCE_KEY, { schema_version: 2, theme: canonical, appearance, rev: changed ? view.rev + 1 : view.rev }, opts);
  });
  return next;
}

function validateV2Root(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw badRequest('INVALID_APPEARANCE', 'Ожидается объект настроек UI v2');
  }
  assertNoSecretFields(patch, true);
  for (const key of Object.keys(patch)) {
    if (!ROOT_KEYS.includes(key)) throw badRequest('INVALID_THEME', `Неизвестное поле настроек UI: ${key}`);
  }
  if (Object.hasOwn(patch, 'schema_version') && patch.schema_version !== 2) {
    throw badRequest('INVALID_APPEARANCE', 'Поддерживается только schema_version 2');
  }
  if (Object.hasOwn(patch, 'theme') && patch.theme !== undefined
    && !isCanonicalPreset(patch.theme) && !isValidUiTheme(patch.theme)) {
    throw badRequest('INVALID_THEME', `Недопустимая тема UI: ${String(patch.theme)}`);
  }
}

function mergeAppearance(base, patchApp, theme, themeChanged) {
  if (patchApp !== undefined && (!patchApp || typeof patchApp !== 'object' || Array.isArray(patchApp))) {
    throw badRequest('INVALID_APPEARANCE', 'Ожидается объект appearance');
  }
  const src = patchApp || {};
  for (const key of Object.keys(src)) {
    if (!APPEARANCE_KEYS.includes(key)) throw badRequest('INVALID_APPEARANCE', `Неизвестное поле appearance: ${key}`);
  }
  const merged = { ...base };
  for (const [key, list] of Object.entries(ENUMS)) {
    if (Object.hasOwn(src, key) && src[key] !== undefined) merged[key] = src[key];
    if (!list.includes(merged[key])) throw badRequest('INVALID_APPEARANCE', `Недопустимое значение ${key}: ${String(merged[key])}`);
  }
  if (Object.hasOwn(src, 'bubble_tails') && src.bubble_tails !== undefined) merged.bubble_tails = src.bubble_tails;
  if (typeof merged.bubble_tails !== 'boolean') throw badRequest('INVALID_APPEARANCE', 'bubble_tails должен быть boolean');
  for (const [key, spec] of Object.entries(SOFT_ENUMS)) {
    if (Object.hasOwn(src, key) && src[key] !== undefined) {
      merged[key] = spec.list.includes(src[key]) ? src[key] : spec.fallback;
    } else if (!spec.list.includes(merged[key])) {
      merged[key] = spec.fallback;
    }
  }
  if (Object.hasOwn(src, 'bot_collapse') && src.bot_collapse !== undefined) {
    merged.bot_collapse = typeof src.bot_collapse === 'boolean' ? src.bot_collapse : true;
  } else if (typeof merged.bot_collapse !== 'boolean') {
    merged.bot_collapse = true;
  }
  const densityChanged = Object.hasOwn(src, 'density') && src.density !== undefined && src.density !== base.density;
  if (Object.hasOwn(src, 'overrides') && src.overrides !== undefined) {
    merged.overrides = sanitizeOverrides(src.overrides, theme, merged.density);
  } else if (themeChanged) {
    merged.overrides = {};
  } else if (densityChanged && merged.overrides) {
    const nextOverrides = { ...merged.overrides };
    for (const sk of SPACING_KEYS) delete nextOverrides[sk];
    merged.overrides = nextOverrides;
  } else if (merged.overrides) {
    merged.overrides = sanitizeOverrides(merged.overrides, theme, merged.density);
  }
  return shapeAppearance(merged);
}

export function updateUiSettingsV2(db, patch = {}, { now } = {}) {
  validateV2Root(patch);
  const opts = now === undefined ? undefined : { now };
  return withTransaction(db, () => {
    const view = getUiSettingsV2(db);
    const hasTheme = Object.hasOwn(patch, 'theme') && patch.theme !== undefined;
    const theme = hasTheme ? aliasToCanonical(patch.theme) : view.settings.theme;
    const themeChanged = theme !== view.settings.theme;
    const appearance = mergeAppearance(view.settings.appearance, patch.appearance, theme, themeChanged);
    const changed = themeChanged || JSON.stringify(appearance) !== JSON.stringify(view.settings.appearance);
    const rev = changed ? view.rev + 1 : view.rev;
    if (changed) {
      setSetting(db, UI_SETTINGS_KEY, { theme: legacyProject(theme) }, opts);
      setSetting(db, UI_APPEARANCE_KEY, { schema_version: 2, theme, appearance, rev }, opts);
    }
    return { ...getUiSettingsV2(db), changed };
  });
}