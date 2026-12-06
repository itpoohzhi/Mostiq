// API-контракт настроек UI: обратная совместимость v1, v2 schema и события после коммита.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers } from '../src/api.js';
import { openReadOnlySnapshot, getSetting } from '../src/db.js';
import { UI_APPEARANCE_KEY } from '../src/ui-settings.js';
import { PRESET_IDS, DEFAULT_PRESET_ID } from '../src/ui-presets.js';
import { BURST_WINDOW_MS } from '../src/bursts.js';
import { OVERRIDES_ENABLED } from '../src/ui-overrides.js';
import { testDb } from './helpers.js';

const NOW = 1_700_000_100_000;
const HEX = String.fromCharCode(35);

function settingsCount(db) {
  return db.prepare('SELECT count(*) AS n FROM app_settings').get().n;
}

function makeHandlers(db, events) {
  return createHandlers({
    db,
    env: {},
    now: () => NOW,
    emit: (type, payload) => events.push({ type, payload }),
  });
}

function setup(t) {
  const ctx = testDb();
  t.after(() => ctx.close());
  const events = [];
  return { ctx, events, handlers: makeHandlers(ctx.db, events) };
}

function getSchema(handlers, value) {
  const query = value === undefined ? new URLSearchParams() : new URLSearchParams({ schema: value });
  return handlers.getUiSettings({ query });
}

function patch(handlers, body) {
  return handlers.patchUiSettings({ body });
}

test('v1 GET без schema и со schema=1 сохраняет byte-equal ответ и не пишет в БД', (t) => {
  const { ctx, handlers } = setup(t);
  const expected = '{"settings":{"theme":"mattermost"}}';
  const plain = getSchema(handlers);
  const explicit = getSchema(handlers, '1');
  assert.equal(plain.status, 200);
  assert.equal(JSON.stringify(plain.body), expected);
  assert.equal(JSON.stringify(explicit.body), expected);
  assert.deepEqual(plain, explicit);
  assert.equal(settingsCount(ctx.db), 0);
  assert.equal(getSetting(ctx.db, 'ui_settings', null), null);
});

test('GET schema=2 возвращает полный v2 DTO на readOnly snapshot без записей', (t) => {
  const { ctx } = setup(t);
  const ro = openReadOnlySnapshot(ctx.file);
  t.after(() => ro.close());
  const handlers = makeHandlers(ro, []);
  const res = getSchema(handlers, '2');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.settings, {
    schema_version: 2,
    theme: DEFAULT_PRESET_ID,
    appearance: {
      sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy',
      bubble_radius: 'soft', bubble_tails: false, contrast: 'normal',
      message_layout: 'compact_slack', bot_collapse: true, wallpaper_mode: 'gray', overrides: {},
    },
  });
  assert.deepEqual(res.body.capabilities, {
    schema: 2, overrides: OVERRIDES_ENABLED, presets: PRESET_IDS, group_window_ms: BURST_WINDOW_MS,
  });
  assert.equal(res.body.rev, 0);
  assert.deepEqual(Object.keys(res.body), ['settings', 'capabilities', 'rev']);
  assert.equal(settingsCount(ro), 0);
});

test('GET с неизвестной schema возвращает 400 UNKNOWN_SCHEMA', (t) => {
  const { ctx, events, handlers } = setup(t);
  for (const schema of ['0', '3', '', 'v2']) {
    const res = getSchema(handlers, schema);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'UNKNOWN_SCHEMA');
    assert.equal(typeof res.body.error.message, 'string');
  }
  assert.equal(settingsCount(ctx.db), 0);
  assert.equal(events.length, 0);
});

test('v2 PATCH атомарно пишет оба ключа и эмитит ui затем ui_v2', (t) => {
  const { ctx, events, handlers } = setup(t);
  const body = { settings: {
    schema_version: 2, theme: 'mattermost-quartz', appearance: { density: 'roomy' },
  } };
  const res = patch(handlers, body);
  assert.equal(res.status, 200);
  assert.equal(res.body.settings.schema_version, 2);
  assert.equal(res.body.settings.theme, 'mattermost-quartz');
  assert.equal(res.body.settings.appearance.density, 'roomy');
  assert.equal(res.body.rev, 1);
  assert.equal(Object.hasOwn(res.body, 'changed'), false);
  assert.deepEqual(getSetting(ctx.db, 'ui_settings'), { theme: 'mattermost' });
  const stored = getSetting(ctx.db, UI_APPEARANCE_KEY);
  assert.equal(stored.theme, 'mattermost-quartz');
  assert.equal(stored.rev, 1);
  assert.equal(events.length, 2);
  assert.deepEqual(events[0], {
    type: 'settings.updated', payload: { scope: 'ui', settings: { theme: 'mattermost' } },
  });
  assert.deepEqual(events[1], {
    type: 'settings.updated',
    payload: { scope: 'ui_v2', settings: res.body.settings, rev: 1 },
  });
  const again = patch(handlers, body);
  assert.equal(again.status, 200);
  assert.equal(again.body.rev, 1);
  assert.equal(events.length, 2, 'no-op PATCH не должен публиковать события');
});

test('ошибка внутри v2 транзакции откатывает оба ключа и даёт ноль событий', (t) => {
  const { ctx, events, handlers } = setup(t);
  const seed = patch(handlers, { schema_version: 2, theme: 'mattermost-quartz' });
  assert.equal(seed.status, 200);
  events.length = 0;
  const legacyBefore = getSetting(ctx.db, 'ui_settings');
  const v2Before = getSetting(ctx.db, UI_APPEARANCE_KEY);
  const rejected = patch(handlers, {
    settings: { schema_version: 2, theme: 'sber', appearance: { density: 'giant' } },
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.body.error.code, 'INVALID_APPEARANCE');
  assert.deepEqual(getSetting(ctx.db, 'ui_settings'), legacyBefore);
  assert.deepEqual(getSetting(ctx.db, UI_APPEARANCE_KEY), v2Before);
  assert.equal(events.length, 0);
});

test('v1 PATCH сохраняет прежний response/SSE и обновляет v2-проекцию', (t) => {
  const { ctx, events, handlers } = setup(t);
  const res = patch(handlers, { theme: 'sber' });
  assert.equal(res.status, 200);
  assert.equal(JSON.stringify(res.body), '{"settings":{"theme":"sber"}}');
  assert.deepEqual(events, [{
    type: 'settings.updated', payload: { scope: 'ui', settings: { theme: 'sber' } },
  }]);
  assert.deepEqual(getSetting(ctx.db, 'ui_settings'), { theme: 'sber' });
  assert.equal(getSetting(ctx.db, UI_APPEARANCE_KEY).theme, 'sber-corporate');
  const v2 = getSchema(handlers, '2');
  assert.equal(v2.body.settings.theme, 'sber-corporate');
  assert.equal(v2.body.rev, 1);
  const bad = patch(handlers, { theme: 'neon-dark' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_THEME');
  assert.equal(events.length, 1);
});

test('конкурентные GUI v2 и CLI v1 PATCH не теряют appearance и дают согласованный rev', async (t) => {
  const { ctx, events, handlers } = setup(t);
  const cliEvents = [];
  const cli = makeHandlers(ctx.db, cliEvents);
  const [gui, legacy] = await Promise.all([
    Promise.resolve().then(() => patch(handlers, { settings: {
      schema_version: 2, theme: 'mattermost-quartz', appearance: { density: 'roomy' },
    } })),
    Promise.resolve().then(() => patch(cli, { theme: 'sber' })),
  ]);
  assert.equal(gui.status, 200);
  assert.deepEqual(legacy.body, { settings: { theme: 'sber' } });
  const current = getSchema(handlers, '2').body;
  assert.equal(current.settings.theme, 'sber-corporate');
  assert.equal(current.settings.appearance.density, 'roomy');
  assert.deepEqual(current.settings.appearance.overrides, {});
  assert.equal(current.rev, 2);
  assert.equal(events.length, 2);
  assert.equal(cliEvents.length, 1);
  assert.equal(cliEvents[0].payload.scope, 'ui');
});

test('секретные поля и низкий контраст возвращают 400 без записи и событий', (t) => {
  const { ctx, events, handlers } = setup(t);
  const marker = ['tok', 'en'].join('');
  const secretKey = ['api', marker].join('');
  const secret = patch(handlers, { settings: {
    schema_version: 2, appearance: { [secretKey]: 'value' },
  } });
  assert.equal(secret.status, 400);
  assert.equal(secret.body.error.code, 'SETTING_SECRET_FORBIDDEN');
  const legacySecret = patch(handlers, { theme: 'sber', [secretKey]: 'value' });
  assert.equal(legacySecret.status, 400);
  assert.equal(legacySecret.body.error.code, 'SETTING_SECRET_FORBIDDEN');
  const contrast = patch(handlers, { appearance: {
    overrides: { '--accent-primary': `${HEX}eeeeee` },
  } });
  assert.equal(contrast.status, 400);
  assert.equal(contrast.body.error.code, 'OVERRIDE_CONTRAST_LOW');
  assert.equal(settingsCount(ctx.db), 0);
  assert.equal(events.length, 0);
});
