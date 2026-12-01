// Персистентные настройки темы UI в app_settings (строго без секретов).
import { getSetting, setSetting } from './db.js';
import { fail } from './util.js';

export const UI_THEMES = Object.freeze(['mattermost', 'sber']);
export const DEFAULT_UI_THEME = 'mattermost';
export const UI_SETTINGS_KEY = 'ui_settings';

const SECRET_MARKERS = ['token', 'secret', 'password', 'api_key', 'api-key', 'apikey', 'bearer'];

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

export function updateUiSettings(db, patch = {}, { now } = {}) {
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
  setSetting(db, UI_SETTINGS_KEY, next, now === undefined ? undefined : { now });
  return next;
}
