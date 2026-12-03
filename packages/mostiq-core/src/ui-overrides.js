// Строгий канонизатор UI overrides: явный reject 400 ДО грамматики (без тихого вырезания).
// Никаких цветовых литералов: цвета проверяются только через contrast.js и якоря пресета.
import { fail } from './util.js';
import { OVERRIDE_WHITELIST, getPreset } from './ui-presets.js';
import { parseCssColor, compositeOver, meetsRatio } from './contrast.js';

// Kill-switch: при false API-слой обязан отклонять любые overrides.
export const OVERRIDES_ENABLED = true;

const SECRET_MARKERS = ['token', 'secret', 'password', 'api_key', 'api-key', 'apikey', 'bearer'];
const MAX_VALUE_LEN = 64;
const MIN_RATIO = 4.5;
const KEY_RE = /^--[a-z0-9-]+$/;
const PX_RE = /^(\d{1,3})px$/;
const ASCII_RE = /^[\x20-\x7e]+$/;
const FORBIDDEN_VALUE_RE = /\\|\/\*|\*\/|['"`;{}]|var\(|url\(|expression/i;

// Парные контрастные якоря пресета для каждого разрешённого цветового ключа.
const ANCHOR_PAIRS = Object.freeze({
  '--bubble-bg-self': ['textPrimaryL'],
  '--bubble-bg-other': ['textPrimaryL'],
  '--rail-bg': ['railTextL'],
  '--accent-primary': ['pageL', 'surfaceSelfL'],
  '--accent-hover': ['pageL', 'surfaceSelfL'],
  '--text-link': ['pageL', 'surfaceSelfL'],
});
const FG_KEYS = ['--text-link', '--accent-primary', '--accent-hover'];
const BG_KEYS = ['--bubble-bg-self', '--bubble-bg-other', '--rail-bg'];
export const SPACING_KEYS = Object.freeze(['--feed-gap', '--group-gap', '--bubble-pad-y', '--bubble-pad-x']);
const DENSITY_SPACING_DEFAULTS = Object.freeze({
  compact: { feedGap: 10, groupGap: 2 },
  cozy: { feedGap: 18, groupGap: 4 },
  roomy: { feedGap: 30, groupGap: 8 },
});

function defaultSecretMarker(text) {
  const low = String(text).toLowerCase();
  return SECRET_MARKERS.some((marker) => low.includes(marker));
}

function defaultBadRequest(code, message) {
  const err = fail(400, code, message);
  err.statusCode = 400;
  return err;
}

function assertNoSecretKeys(value, hasSecretMarker, badRequest) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertNoSecretKeys(item, hasSecretMarker, badRequest);
    return;
  }
  for (const [key, val] of Object.entries(value)) {
    if (hasSecretMarker(key)) {
      throw badRequest('SETTING_SECRET_FORBIDDEN', `Ключ overrides похож на секрет: ${key}`);
    }
    assertNoSecretKeys(val, hasSecretMarker, badRequest);
  }
}

function checkRawValue(key, val, hasSecretMarker, badRequest) {
  if (typeof val === 'string' && hasSecretMarker(val)) {
    throw badRequest('SETTING_SECRET_FORBIDDEN', `Значение ${key} похоже на секрет`);
  }
  const structural =
    typeof val !== 'string' || val.length === 0 || val.length > MAX_VALUE_LEN ||
    !ASCII_RE.test(val) || FORBIDDEN_VALUE_RE.test(val);
  if (structural) {
    throw badRequest('OVERRIDE_VALUE_INVALID', `Недопустимое значение overrides: ${key}`);
  }
}

function normalizeLength(key, val, badRequest) {
  const [min, max] = OVERRIDE_WHITELIST.lengths[key];
  const m = val.match(PX_RE);
  const n = m ? Number(m[1]) : NaN;
  if (!m || n < min || n > max) {
    throw badRequest('OVERRIDE_VALUE_INVALID', `Длина ${key} вне диапазона ${min}..${max}px`);
  }
  return `${n}px`;
}

function assertColorContrast(colors, anchors, badRequest) {
  for (const [key, color] of Object.entries(colors)) {
    for (const anchor of ANCHOR_PAIRS[key]) {
      const anchorL = anchors[anchor];
      if (!meetsRatio(compositeOver(color, anchorL), anchorL, MIN_RATIO)) {
        throw badRequest('OVERRIDE_CONTRAST_LOW', `${key}: контраст с ${anchor} ниже ${MIN_RATIO}:1`);
      }
    }
  }
  for (const fg of FG_KEYS) {
    if (!colors[fg]) continue;
    for (const bg of BG_KEYS) {
      if (!colors[bg]) continue;
      const bgL = compositeOver(colors[bg], anchors.pageL);
      if (!meetsRatio(compositeOver(colors[fg], bgL), bgL, MIN_RATIO)) {
        throw badRequest('OVERRIDE_CONTRAST_LOW', `${fg}: контраст с парным ${bg} ниже ${MIN_RATIO}:1`);
      }
    }
  }
}

export function sanitizeAndValidateOverrides(
  overrides,
  presetId,
  { hasSecretMarker = defaultSecretMarker, badRequest = defaultBadRequest, density = 'cozy' } = {},
) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw badRequest('INVALID_APPEARANCE', 'Ожидается объект overrides');
  }
  assertNoSecretKeys(overrides, hasSecretMarker, badRequest);
  const preset = getPreset(presetId);
  const colors = {};
  const out = {};
  for (const [key, raw] of Object.entries(overrides)) {
    const isColor = OVERRIDE_WHITELIST.colors.includes(key);
    const isLength = Object.hasOwn(OVERRIDE_WHITELIST.lengths, key);
    if (!KEY_RE.test(key) || (!isColor && !isLength)) {
      throw badRequest('OVERRIDE_KEY_FORBIDDEN', `Ключ overrides запрещён: ${key}`);
    }
    checkRawValue(key, raw, hasSecretMarker, badRequest);
    if (isLength) {
      out[key] = normalizeLength(key, raw, badRequest);
      continue;
    }
    const value = raw.trim().toLowerCase();
    const color = parseCssColor(value);
    if (!color) {
      throw badRequest('OVERRIDE_VALUE_INVALID', `Недопустимый цвет для ${key}`);
    }
    colors[key] = color;
    out[key] = value;
  }
  if (out['--feed-gap'] !== undefined || out['--group-gap'] !== undefined) {
    const base = DENSITY_SPACING_DEFAULTS[density] || DENSITY_SPACING_DEFAULTS.cozy;
    const feedGap = out['--feed-gap'] !== undefined ? Number.parseInt(out['--feed-gap'], 10) : base.feedGap;
    const groupGap = out['--group-gap'] !== undefined ? Number.parseInt(out['--group-gap'], 10) : base.groupGap;
    if (groupGap > feedGap - 4) {
      throw badRequest('OVERRIDE_VALUE_INVALID', 'Внутри группы должно быть минимум на 4 px плотнее, чем между группами');
    }
  }
  assertColorContrast(colors, preset.contrastAnchors, badRequest);
  return out;
}
