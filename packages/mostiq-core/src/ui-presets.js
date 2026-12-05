// SSOT пресетов UI: канонические id, легаси-алиасы и белый список overrides.
// Значения цветов задаются только через контрастные якоря (без литералов цвета).
import { readFileSync } from 'node:fs';

const raw = JSON.parse(readFileSync(new URL('./ui-presets.json', import.meta.url), 'utf8'));

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const PRESETS = deepFreeze(raw.presets);

export const UI_PRESETS = PRESETS;
export const PRESET_IDS = Object.freeze(PRESETS.map((preset) => preset.id));
export const DEFAULT_PRESET_ID = raw.defaultPresetId;
export const LEGACY_ALIAS_MAP = deepFreeze({ ...raw.legacyAliasMap });
export const OVERRIDE_WHITELIST = deepFreeze(raw.overrideWhitelist);
export const SIDEBAR_MODES = deepFreeze([...raw.sidebarModes]);
export const FEED_STYLES = deepFreeze([...raw.feedStyles]);
export const DENSITIES = deepFreeze([...raw.densities]);
export const BUBBLE_RADII = deepFreeze([...raw.bubbleRadii]);
export const CONTRASTS = deepFreeze([...raw.contrasts]);
export const MESSAGE_LAYOUTS = deepFreeze([...(raw.messageLayouts || ['compact_slack', 'card_top'])]);
export const WALLPAPER_MODES = deepFreeze([...(raw.wallpaperModes || ['gray', 'theme', 'off'])]);

const PRESET_BY_ID = new Map(PRESETS.map((preset) => [preset.id, preset]));

export function isCanonicalPreset(id) {
  return typeof id === 'string' && PRESET_BY_ID.has(id);
}

export function aliasToCanonical(id) {
  if (isCanonicalPreset(id)) return id;
  if (typeof id === 'string' && Object.hasOwn(LEGACY_ALIAS_MAP, id)) {
    return LEGACY_ALIAS_MAP[id];
  }
  return DEFAULT_PRESET_ID;
}

export function getPreset(id) {
  return PRESET_BY_ID.get(aliasToCanonical(id));
}

export function legacyProject(canonicalId) {
  const preset = getPreset(canonicalId);
  return preset.id === 'sber-corporate' ? 'sber' : 'mattermost';
}
