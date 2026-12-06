// Тесты v2 настроек UI: реконсиляция после рестарта, сброс overrides, строгая валидация.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openDatabase, openReadOnlySnapshot, getSetting, setSetting, withTransaction,
} from '../src/db.js';
import { PRESET_IDS, DEFAULT_PRESET_ID } from '../src/ui-presets.js';
import { BURST_WINDOW_MS } from '../src/bursts.js';
import { OVERRIDES_ENABLED } from '../src/ui-overrides.js';
import {
  UI_APPEARANCE_KEY, getUiSettings, getUiSettingsV2, updateUiSettings, updateUiSettingsV2,
} from '../src/ui-settings.js';
import { testDb, cleanup } from './helpers.js';

const HEX = String.fromCharCode(35);
const DENIM_OVERRIDES = { '--sidebar-w': '300px', '--bubble-radius': '8px', '--accent-primary': `${HEX}0b57d0` };
const QUARTZ_APPEARANCE = { density: 'roomy', bubble_tails: true, overrides: DENIM_OVERRIDES };

function reopen(t, ctx) {
  ctx.db.close();
  ctx.db = openDatabase({ dataDir: ctx.dir }).db;
  return ctx.db;
}

function seedQuartz(ctx) {
  updateUiSettingsV2(ctx.db, { schema_version: 2, theme: 'mattermost-quartz', appearance: QUARTZ_APPEARANCE });
}

test('getUiSettingsV2 на пустой БД: дефолт бандла пресета и capabilities', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const v = getUiSettingsV2(ctx.db);
  assert.deepEqual(v.settings, {
    schema_version: 2,
    theme: DEFAULT_PRESET_ID,
    appearance: {
      sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy',
      bubble_radius: 'soft', bubble_tails: false, contrast: 'normal',
      message_layout: 'compact_slack', bot_collapse: true, wallpaper_mode: 'gray', overrides: {},
    },
  });
  assert.deepEqual(v.capabilities, { schema: 2, overrides: OVERRIDES_ENABLED, presets: PRESET_IDS, group_window_ms: BURST_WINDOW_MS });
  assert.equal(v.rev, 0);
  assert.equal(getSetting(ctx.db, 'ui_settings', null), null);
  assert.equal(getSetting(ctx.db, UI_APPEARANCE_KEY, null), null);
});

test('v1 PATCH пишет оба ключа в одной транзакции и сохраняет appearance-ручки', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  seedQuartz(ctx);
  const dto = updateUiSettings(ctx.db, { theme: 'sber', junk: 1 });
  assert.deepEqual(dto, { theme: 'sber' });
  assert.deepEqual(getSetting(ctx.db, 'ui_settings', null), { theme: 'sber' });
  const stored = getSetting(ctx.db, UI_APPEARANCE_KEY, null);
  assert.equal(stored.theme, 'sber-corporate');
  assert.equal(stored.appearance.density, 'roomy');
  assert.equal(stored.appearance.bubble_tails, true);
  assert.deepEqual(stored.appearance.overrides, {});
  const v = getUiSettingsV2(ctx.db);
  assert.equal(v.settings.theme, 'sber-corporate');
  assert.equal(v.rev, stored.rev);
});

test('реконсиляция после рестарта: legacy PATCH sber -> sber-corporate с сохранением ручек', (t) => {
  const ctx = testDb();
  t.after(() => { try { ctx.db.close(); } catch { /* уже закрыт */ } cleanup(ctx.dir); });
  seedQuartz(ctx);
  withTransaction(ctx.db, () => setSetting(ctx.db, 'ui_settings', { theme: 'sber' }));
  const db = reopen(t, ctx);
  const v = getUiSettingsV2(db);
  assert.equal(v.settings.theme, 'sber-corporate');
  assert.equal(v.settings.appearance.density, 'roomy');
  assert.equal(v.settings.appearance.bubble_tails, true);
  // Валидные на новом пресете overrides сохраняются (контраст проходит).
  assert.deepEqual(v.settings.appearance.overrides, DENIM_OVERRIDES);
  assert.deepEqual(getUiSettings(db), { theme: 'sber' });
  assert.equal(getSetting(db, UI_APPEARANCE_KEY).theme, 'mattermost-quartz');
});

test('реконсиляция после рестарта: legacy PATCH mattermost -> детерминированный denim', (t) => {
  const ctx = testDb();
  t.after(() => { try { ctx.db.close(); } catch { /* уже закрыт */ } cleanup(ctx.dir); });
  seedQuartz(ctx);
  assert.deepEqual(updateUiSettings(ctx.db, { theme: 'mattermost' }), { theme: 'mattermost' });
  const db = reopen(t, ctx);
  const first = getUiSettingsV2(db);
  const second = getUiSettingsV2(db);
  assert.deepEqual(first, second);
  assert.equal(first.settings.theme, 'mattermost-denim');
  assert.equal(first.settings.appearance.density, 'roomy');
  assert.equal(first.settings.appearance.bubble_tails, true);
  assert.deepEqual(first.settings.appearance.overrides, {});
  assert.deepEqual(getUiSettings(db), { theme: 'mattermost' });
});

test('getUiSettingsV2 — чистое чтение: работает на readOnly-снапшоте без записей', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  seedQuartz(ctx);
  withTransaction(ctx.db, () => setSetting(ctx.db, 'ui_settings', { theme: 'sber' }));
  const before = getSetting(ctx.db, UI_APPEARANCE_KEY);
  const ro = openReadOnlySnapshot(ctx.file);
  t.after(() => ro.close());
  const v = getUiSettingsV2(ro);
  assert.equal(v.settings.theme, 'sber-corporate');
  assert.equal(v.settings.appearance.density, 'roomy');
  assert.deepEqual(getSetting(ctx.db, UI_APPEARANCE_KEY), before);
});

test('сломанный ui_appearance_v2: чистое чтение берёт дефолт бандла из v1-темы', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  setSetting(ctx.db, 'ui_settings', { theme: 'sber' });
  setSetting(ctx.db, UI_APPEARANCE_KEY, { theme: 'neon-dark', appearance: null, rev: 'x' });
  const v = getUiSettingsV2(ctx.db);
  assert.equal(v.settings.theme, 'sber-corporate');
  assert.equal(v.settings.appearance.bubble_radius, 'round');
  assert.deepEqual(v.settings.appearance.overrides, {});
  assert.equal(v.rev, 0);
});

test('смена пресета без явных overrides очищает их; явный сброс {} работает', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  seedQuartz(ctx);
  const switched = updateUiSettingsV2(ctx.db, { theme: 'mattermost-onyx' });
  assert.equal(switched.changed, true);
  assert.equal(switched.settings.theme, 'mattermost-onyx');
  assert.deepEqual(switched.settings.appearance.overrides, {});
  assert.equal(switched.settings.appearance.density, 'roomy');
  assert.deepEqual(getSetting(ctx.db, 'ui_settings'), { theme: 'mattermost' });
  updateUiSettingsV2(ctx.db, { appearance: { overrides: { '--sidebar-w': '280px' } } });
  const reset = updateUiSettingsV2(ctx.db, { appearance: { overrides: {} } });
  assert.deepEqual(reset.settings.appearance.overrides, {});
  assert.equal(reset.changed, true);
});

test('монотонный rev: no-op не бампает rev и не пишет в БД', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const a = updateUiSettingsV2(ctx.db, { schema_version: 2, theme: 'mattermost-quartz', appearance: QUARTZ_APPEARANCE });
  const stored = getSetting(ctx.db, UI_APPEARANCE_KEY);
  const b = updateUiSettingsV2(ctx.db, { schema_version: 2, theme: 'mattermost-quartz', appearance: QUARTZ_APPEARANCE });
  assert.equal(a.changed, true);
  assert.equal(b.changed, false);
  assert.equal(b.rev, a.rev);
  assert.deepEqual(getSetting(ctx.db, UI_APPEARANCE_KEY), stored);
  const c = updateUiSettingsV2(ctx.db, { appearance: { density: 'compact' } });
  assert.equal(c.changed, true);
  assert.equal(c.rev, a.rev + 1);
});

test('отклоняет неизвестные ключи root и appearance (400)', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  assert.throws(() => updateUiSettingsV2(ctx.db, { theme: 'sber', mode: 'x' }),
    (e) => e.statusCode === 400 && e.code === 'INVALID_THEME');
  assert.throws(() => updateUiSettingsV2(ctx.db, { appearance: { corners: 'round' } }),
    (e) => e.statusCode === 400 && e.code === 'INVALID_APPEARANCE');
  assert.throws(() => updateUiSettingsV2(ctx.db, { schema_version: 3 }),
    (e) => e.statusCode === 400 && e.code === 'INVALID_APPEARANCE');
  assert.throws(() => updateUiSettingsV2(ctx.db, { theme: 'neon-dark' }),
    (e) => e.statusCode === 400 && e.code === 'INVALID_THEME');
  assert.equal(getSetting(ctx.db, UI_APPEARANCE_KEY, null), null);
});

test('отклоняет плохие enum/boolean значения appearance (400 INVALID_APPEARANCE)', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  for (const appearance of [{ density: 'giant' }, { bubble_tails: 'yes' }, { contrast: 'ultra' }, { feed_style: 'cards' }]) {
    assert.throws(() => updateUiSettingsV2(ctx.db, { appearance }),
      (e) => e.statusCode === 400 && e.code === 'INVALID_APPEARANCE');
  }
  assert.throws(() => updateUiSettingsV2(ctx.db, { appearance: [] }),
    (e) => e.statusCode === 400 && e.code === 'INVALID_APPEARANCE');
});

test('отклоняет секретные ключи рекурсивно, включая overrides (SETTING_SECRET_FORBIDDEN)', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const marker = ['tok', 'en'].join('');
  const secretKey = `api_${marker}`;
  const cases = [
    { [secretKey]: 'x' },
    { appearance: { [secretKey]: 'x' } },
    { appearance: { overrides: { [`--${marker}`]: '10px' } } },
    { appearance: { overrides: { '--sidebar-w': `Bearer ${marker}` } } },
  ];
  for (const patch of cases) {
    assert.throws(() => updateUiSettingsV2(ctx.db, patch),
      (e) => e.statusCode === 400 && e.code === 'SETTING_SECRET_FORBIDDEN');
  }
  assert.equal(getSetting(ctx.db, UI_APPEARANCE_KEY, null), null);
});

test('overrides вне whitelist и с низким контрастом отклоняются без записи', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  assert.throws(() => updateUiSettingsV2(ctx.db, { appearance: { overrides: { '--evil': '1px' } } }),
    (e) => e.statusCode === 400 && e.code === 'OVERRIDE_KEY_FORBIDDEN');
  assert.throws(() => updateUiSettingsV2(ctx.db, { appearance: { overrides: { '--sidebar-w': '999px' } } }),
    (e) => e.statusCode === 400 && e.code === 'OVERRIDE_VALUE_INVALID');
  assert.throws(() => updateUiSettingsV2(ctx.db, { appearance: { overrides: { '--accent-primary': `${HEX}eeeeee` } } }),
    (e) => e.statusCode === 400 && e.code === 'OVERRIDE_CONTRAST_LOW');
  assert.equal(getSetting(ctx.db, UI_APPEARANCE_KEY, null), null);
});