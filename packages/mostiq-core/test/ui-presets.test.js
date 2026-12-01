// Тесты SSOT пресетов UI: ровно 5 пресетов, ship defaults, алиасы и запрет цветовых литералов/секретов.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  UI_PRESETS, PRESET_IDS, DEFAULT_PRESET_ID, LEGACY_ALIAS_MAP, OVERRIDE_WHITELIST,
  SIDEBAR_MODES, FEED_STYLES, DENSITIES, BUBBLE_RADII, CONTRASTS,
  isCanonicalPreset, aliasToCanonical, getPreset, legacyProject,
} from '../src/ui-presets.js';

const jsonText = readFileSync(new URL('../src/ui-presets.json', import.meta.url), 'utf8');
const jsText = readFileSync(new URL('../src/ui-presets.js', import.meta.url), 'utf8');
const raw = JSON.parse(jsonText);

// Паттерны собираются без литералов, чтобы сам тест не нарушал запрет цветовых литералов и секретов.
const HEX_LITERAL = new RegExp(`${String.fromCharCode(35)}[0-9a-fA-F]{3,8}`);
const RGB_CALL = new RegExp(`${['r', 'g', 'b'].join('')}a?\\s*\\(`);
const SECRET_MARKER = ['tok', 'en'].join('');

test('ровно 5 пресетов с уникальными каноническими id', () => {
  assert.equal(UI_PRESETS.length, 5);
  assert.equal(raw.presets.length, 5);
  assert.deepEqual([...PRESET_IDS], [
    'mattermost-denim', 'mattermost-quartz', 'mattermost-onyx', 'sber-corporate', 'telegram-classic',
  ]);
  assert.equal(new Set(PRESET_IDS).size, 5);
  assert.deepEqual(JSON.parse(JSON.stringify(UI_PRESETS)), raw.presets);
});

test('ship defaults: mattermost-denim, compact, bubbles', () => {
  assert.equal(DEFAULT_PRESET_ID, 'mattermost-denim');
  assert.equal(raw.defaultPresetId, 'mattermost-denim');
  const preset = getPreset(DEFAULT_PRESET_ID);
  assert.equal(preset.id, 'mattermost-denim');
  assert.equal(preset.bundle.sidebar_mode, 'compact');
  assert.equal(preset.bundle.feed_style, 'bubbles');
});

test('алиасы mattermost <-> mattermost-denim', () => {
  assert.equal(LEGACY_ALIAS_MAP.mattermost, 'mattermost-denim');
  assert.equal(aliasToCanonical('mattermost'), 'mattermost-denim');
  assert.equal(legacyProject('mattermost-denim'), 'mattermost');
  assert.equal(getPreset('mattermost').id, 'mattermost-denim');
  assert.equal(getPreset('mattermost-denim').legacyAlias, 'mattermost');
});

test('алиасы sber <-> sber-corporate', () => {
  assert.equal(LEGACY_ALIAS_MAP.sber, 'sber-corporate');
  assert.equal(aliasToCanonical('sber'), 'sber-corporate');
  assert.equal(legacyProject('sber-corporate'), 'sber');
  assert.equal(getPreset('sber').id, 'sber-corporate');
  assert.equal(getPreset('sber-corporate').legacyAlias, 'sber');
});

test('канонические id, неизвестные значения и fallback на default', () => {
  for (const id of PRESET_IDS) {
    assert.equal(isCanonicalPreset(id), true);
    assert.equal(aliasToCanonical(id), id);
  }
  assert.equal(isCanonicalPreset('mattermost'), false);
  assert.equal(isCanonicalPreset('sber'), false);
  assert.equal(isCanonicalPreset(null), false);
  assert.equal(aliasToCanonical('neon-dark'), DEFAULT_PRESET_ID);
  assert.equal(aliasToCanonical(undefined), DEFAULT_PRESET_ID);
  assert.equal(aliasToCanonical('__proto__'), DEFAULT_PRESET_ID);
  assert.equal(legacyProject('telegram-classic'), 'mattermost');
});

test('bundle каждого пресета использует только допустимые значения и якоря 0..1', () => {
  for (const preset of UI_PRESETS) {
    assert.ok(SIDEBAR_MODES.includes(preset.bundle.sidebar_mode));
    assert.ok(FEED_STYLES.includes(preset.bundle.feed_style));
    assert.ok(DENSITIES.includes(preset.bundle.density));
    assert.ok(BUBBLE_RADII.includes(preset.bundle.bubble_radius));
    assert.ok(CONTRASTS.includes(preset.bundle.contrast));
    for (const value of Object.values(preset.contrastAnchors)) {
      assert.equal(typeof value, 'number');
      assert.ok(value >= 0 && value <= 1);
    }
  }
});

test('экспорты и вложенные объекты заморожены', () => {
  assert.ok(Object.isFrozen(UI_PRESETS));
  assert.ok(Object.isFrozen(PRESET_IDS));
  assert.ok(Object.isFrozen(LEGACY_ALIAS_MAP));
  assert.ok(Object.isFrozen(OVERRIDE_WHITELIST));
  for (const preset of UI_PRESETS) {
    assert.ok(Object.isFrozen(preset));
    assert.ok(Object.isFrozen(preset.bundle));
  }
});

test('whitelist overrides: только css-переменные и валидные диапазоны', () => {
  for (const name of OVERRIDE_WHITELIST.colors) assert.ok(name.startsWith('--'));
  for (const [name, range] of Object.entries(OVERRIDE_WHITELIST.lengths)) {
    assert.ok(name.startsWith('--'));
    assert.equal(range.length, 2);
    assert.ok(range[0] <= range[1]);
  }
});

test('ui-presets.json и ui-presets.js без цветовых литералов и секретных маркеров', () => {
  for (const [label, text] of [['json', jsonText], ['js', jsText]]) {
    assert.equal(HEX_LITERAL.test(text), false, `${label}: найден hex-литерал`);
    assert.equal(RGB_CALL.test(text), false, `${label}: найден вызов rgb/rgba`);
    assert.equal(text.toLowerCase().includes(SECRET_MARKER), false, `${label}: найден секретный маркер`);
  }
});
