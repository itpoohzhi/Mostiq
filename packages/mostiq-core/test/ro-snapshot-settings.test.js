// Тесты строго read-only снапшота SQLite для чтения UI-настроек (v1, v2 и HTTP GET).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHandlers, matchRoute } from '../src/api.js';
import { openReadOnlySnapshot } from '../src/db.js';
import { createCoreServer } from '../src/server.js';
import { BURST_WINDOW_MS } from '../src/bursts.js';
import { OVERRIDES_ENABLED } from '../src/ui-overrides.js';
import { DEFAULT_PRESET_ID, PRESET_IDS, getPreset } from '../src/ui-presets.js';
import { UI_APPEARANCE_KEY, UI_SETTINGS_KEY, getUiSettings, getUiSettingsV2 } from '../src/ui-settings.js';
import { api, cleanup, tmpDataDir } from './helpers.js';

const NOW = 1_700_000_200_000;
const MIN_SCHEMA_SQL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;`;

function createRoSnapshot(t, rows = []) {
  const dir = tmpDataDir('mm-ro-ui-');
  const file = path.join(dir, 'snapshot.sqlite');
  const rw = new DatabaseSync(file, { allowExtension: false });
  rw.exec(MIN_SCHEMA_SQL);
  rw.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('schema_version', '2');
  const ins = rw.prepare('INSERT INTO app_settings(key, value_json, updated_at) VALUES (?, ?, ?)');
  for (const [key, rawJson] of rows) ins.run(key, rawJson, NOW);
  rw.close();
  const roDb = openReadOnlySnapshot(file);
  t.after(() => {
    try { roDb.close(); } catch { /* уже закрыта */ }
    cleanup(dir);
  });
  return { roDb, file, dir };
}

function readDbState(db) {
  const { data_version: dataVersion } = db.prepare('PRAGMA data_version').get();
  const { total, last } = db.prepare('SELECT total_changes() AS total, changes() AS last').get();
  const rows = db.prepare('SELECT key, value_json FROM app_settings ORDER BY key').all();
  return { dataVersion, total, last, rows };
}

function assertNoWrites(db, before) {
  const after = readDbState(db);
  assert.equal(after.dataVersion, before.dataVersion);
  assert.equal(after.total, 0);
  assert.equal(after.last, 0);
  assert.deepEqual(after.rows, before.rows);
}

function dispatchGet(roDb, rawUrl) {
  const url = new URL(rawUrl, 'http://127.0.0.1');
  const matched = matchRoute(url.pathname, 'GET');
  assert.ok(matched && matched.route.name === 'getUiSettings');
  const handlers = createHandlers({ db: roDb, env: {}, now: () => NOW, emit: () => {} });
  return handlers[matched.route.name]({ params: matched.params, query: url.searchParams, body: {} });
}

function expectedV2(themeId, appearance = null, rev = 0) {
  const app = appearance ?? { ...getPreset(themeId).bundle, overrides: {} };
  return {
    settings: { schema_version: 2, theme: themeId, appearance: app },
    capabilities: { schema: 2, overrides: OVERRIDES_ENABLED, presets: PRESET_IDS, group_window_ms: BURST_WINDOW_MS },
    rev,
  };
}

function assertGetPair(roDb, v1Theme, v2Dto) {
  assert.deepEqual(getUiSettings(roDb), { theme: v1Theme });
  assert.deepEqual(getUiSettingsV2(roDb), v2Dto);
  const r1 = dispatchGet(roDb, '/api/v1/settings/ui');
  const r2 = dispatchGet(roDb, '/api/v1/settings/ui?schema=2');
  assert.equal(r1.status, 200);
  assert.deepEqual(r1.body, { settings: { theme: v1Theme } });
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.body, v2Dto);
}

test('RO-снапшот строго readOnly: v1/v2 и GET без ui_appearance_v2 без записей', (t) => {
  const { roDb } = createRoSnapshot(t, [[UI_SETTINGS_KEY, JSON.stringify({ theme: 'sber' })]]);
  const before = readDbState(roDb);
  assert.equal(before.total, 0);
  assert.throws(
    () => roDb.exec("INSERT INTO app_settings(key,value_json,updated_at) VALUES('probe','1',1)"),
    /readonly/i,
  );
  assertGetPair(roDb, 'sber', expectedV2('sber-corporate'));
  assertNoWrites(roDb, before);
});

test('RO-снапшот с пустой app_settings возвращает дефолты v1/v2 без записей', (t) => {
  const { roDb } = createRoSnapshot(t, []);
  const before = readDbState(roDb);
  assertGetPair(roDb, 'mattermost', expectedV2(DEFAULT_PRESET_ID));
  assertNoWrites(roDb, before);
});

test('RO-снапшот с мусором в ui_settings нормализует в памяти без исключений и записей', (t) => {
  const payloads = [
    '{broken-json',
    JSON.stringify({ theme: 'neon-garbage', extra: 42 }),
    JSON.stringify([1, 2, 3]),
    JSON.stringify(null),
  ];
  for (const raw of payloads) {
    const { roDb } = createRoSnapshot(t, [[UI_SETTINGS_KEY, raw]]);
    const before = readDbState(roDb);
    assert.doesNotThrow(() => assertGetPair(roDb, 'mattermost', expectedV2(DEFAULT_PRESET_ID)));
    assertNoWrites(roDb, before);
  }
});

test('RO-снапшот с рассинхронным и битым ui_appearance_v2 реконсилирует в памяти', (t) => {
  const driftV2 = {
    schema_version: 2,
    theme: 'mattermost-quartz',
    appearance: {
      sidebar_mode: 'wide', feed_style: 'list', density: 'roomy',
      bubble_radius: 'sharp', bubble_tails: true, contrast: 'high',
      overrides: { '--evil': '1px', '--sidebar-w': '300px' },
    },
    rev: 5,
  };
  const { roDb } = createRoSnapshot(t, [
    [UI_SETTINGS_KEY, JSON.stringify({ theme: 'sber' })],
    [UI_APPEARANCE_KEY, JSON.stringify(driftV2)],
  ]);
  const before = readDbState(roDb);
  const expectedApp = {
    ...driftV2.appearance,
    message_layout: 'compact_slack',
    bot_collapse: true,
    wallpaper_mode: 'gray',
    overrides: {},
  };
  assertGetPair(roDb, 'sber', expectedV2('sber-corporate', expectedApp, 5));
  assertNoWrites(roDb, before);

  const broken = createRoSnapshot(t, [
    [UI_SETTINGS_KEY, '{corrupt'],
    [UI_APPEARANCE_KEY, JSON.stringify({ theme: 'unknown', appearance: 'bad', rev: -1 })],
  ]);
  const beforeBroken = readDbState(broken.roDb);
  assertGetPair(broken.roDb, 'mattermost', expectedV2(DEFAULT_PRESET_ID));
  assertNoWrites(broken.roDb, beforeBroken);
});

test('HTTP GET /api/v1/settings/ui и ?schema=2 через createCoreServer на RO-снапшоте', async (t) => {
  const { roDb, dir } = createRoSnapshot(t, [[UI_SETTINGS_KEY, JSON.stringify({ theme: 'bad-theme' })]]);
  const before = readDbState(roDb);
  const authKey = 'ro-snapshot-secret-key';
  const { server } = createCoreServer({ db: roDb, dataDir: dir, token: authKey, env: {}, now: () => NOW });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const v1 = await api(base, authKey, '/api/v1/settings/ui');
  const v2 = await api(base, authKey, '/api/v1/settings/ui?schema=2');
  assert.equal(v1.status, 200);
  assert.deepEqual(v1.body, { settings: { theme: 'mattermost' } });
  assert.equal(v2.status, 200);
  assert.deepEqual(v2.body, expectedV2(DEFAULT_PRESET_ID));
  assertNoWrites(roDb, before);
});
