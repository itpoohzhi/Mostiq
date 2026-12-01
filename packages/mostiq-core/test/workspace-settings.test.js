// Тесты SSOT настроек рабочей области ui_workspace_v1: валидация, clamp, no-op rev, SSE после коммита.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openReadOnlySnapshot, getSetting, setSetting } from '../src/db.js';
import {
  UI_WORKSPACE_KEY,
  WORKSPACE_SSE_SCOPE,
  DEFAULT_WORKSPACE_SETTINGS,
  clampWorkspaceWidths,
  getWorkspaceSettings,
  updateWorkspaceSettings,
} from '../src/workspace-settings.js';
import { testDb, cleanup, tmpDataDir } from './helpers.js';

const NOW = 1_700_000_500_000;

function countAppSettings(db) {
  return db.prepare('SELECT count(*) AS n FROM app_settings').get().n;
}

test('getWorkspaceSettings на пустой БД и RO-снапшотах возвращает дефолты без записей', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const fresh = getWorkspaceSettings(ctx.db);
  assert.deepEqual(fresh, { settings: DEFAULT_WORKSPACE_SETTINGS, rev: 0 });
  assert.equal(countAppSettings(ctx.db), 0);

  const ro = openReadOnlySnapshot(ctx.file);
  t.after(() => ro.close());
  assert.deepEqual(getWorkspaceSettings(ro), { settings: DEFAULT_WORKSPACE_SETTINGS, rev: 0 });

  // Старый RO-снапшот без таблицы app_settings также безопасно отдаёт дефолты.
  const dir = tmpDataDir('mm-ro-ws-');
  const legacyFile = path.join(dir, 'legacy.sqlite');
  const rw = new DatabaseSync(legacyFile, { allowExtension: false });
  rw.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  rw.close();
  const legacyRo = openReadOnlySnapshot(legacyFile);
  t.after(() => {
    try { legacyRo.close(); } catch { /* уже закрыта */ }
    cleanup(dir);
  });
  assert.deepEqual(getWorkspaceSettings(legacyRo), { settings: DEFAULT_WORKSPACE_SETTINGS, rev: 0 });
});

test('getWorkspaceSettings нормализует битые и устаревшие значения без записи в БД', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  setSetting(ctx.db, UI_WORKSPACE_KEY, {
    left_width: 999,
    right_width: 100,
    right_panel_open: 'invalid-bool',
    active_right_tab: 'search',
    rev: -5,
  }, { now: NOW });
  const before = getSetting(ctx.db, UI_WORKSPACE_KEY);
  const res = getWorkspaceSettings(ctx.db);
  assert.deepEqual(res, {
    settings: {
      left_width: 420,
      right_width: 260,
      right_panel_open: true,
      active_right_tab: 'passport',
    },
    rev: 0,
  });
  assert.deepEqual(getSetting(ctx.db, UI_WORKSPACE_KEY), before);
});

test('clampWorkspaceWidths: >=900px держит center>=380 и сжимает right->left; <900px drawer', () => {
  const wide = clampWorkspaceWidths(1440, 260, 340);
  assert.deepEqual(wide, { left: 260, right: 340, center: 838, drawer: false });
  assert.equal(wide.left + wide.center + wide.right + 2, 1440);

  // При 900px и максимальных ширинах сначала сжимается right до 260, затем left до 258.
  const tight = clampWorkspaceWidths(900, 420, 520);
  assert.deepEqual(tight, { left: 258, right: 260, center: 380, drawer: false });
  assert.equal(tight.left + tight.center + tight.right + 2, 900);

  // Если хватает сжатия только right, left остаётся нетронутым.
  const rightOnly = clampWorkspaceWidths(1000, 350, 350);
  assert.deepEqual(rightOnly, { left: 350, right: 268, center: 380, drawer: false });
  assert.equal(rightOnly.left + rightOnly.center + rightOnly.right + 2, 1000);

  // В drawer-режиме (<900px) колонки не переполняют viewport.
  const drawer = clampWorkspaceWidths(899, 300, 400);
  assert.deepEqual(drawer, { left: 300, right: 400, center: 899, drawer: true });
  const narrowDrawer = clampWorkspaceWidths(360, 420, 520);
  assert.deepEqual(narrowDrawer, { left: 360, right: 360, center: 360, drawer: true });

  // При закрытой правой панели центр не урезается под right_width.
  const closedRight = clampWorkspaceWidths(900, 420, 520, { rightPanelOpen: false });
  assert.deepEqual(closedRight, { left: 420, right: 520, center: 479, drawer: false });
});

test('updateWorkspaceSettings валидирует вход и отклоняет секреты (400) без записи и SSE', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const events = [];
  const emit = (type, payload) => events.push({ type, payload });
  const marker = ['tok', 'en'].join('');

  const badPatches = [
    null,
    [],
    { unknown_field: 1 },
    { left_width: '280' },
    { left_width: Number.NaN },
    { right_width: Number.POSITIVE_INFINITY },
    { right_panel_open: 'true' },
    { active_right_tab: 'search' },
    { viewport_width: 0 },
    { rev: -1 },
    { expected_rev: 1.5 },
  ];
  for (const patch of badPatches) {
    assert.throws(
      () => updateWorkspaceSettings(ctx.db, patch, { now: NOW, emit }),
      (err) => err.statusCode === 400 && err.code === 'INVALID_WORKSPACE',
    );
  }

  assert.throws(
    () => updateWorkspaceSettings(ctx.db, { [`api_${marker}`]: 'x' }, { now: NOW, emit }),
    (err) => err.statusCode === 400 && err.code === 'SETTING_SECRET_FORBIDDEN',
  );
  assert.throws(
    () => updateWorkspaceSettings(ctx.db, { active_right_tab: `Bearer ${marker}` }, { now: NOW, emit }),
    (err) => err.statusCode === 400 && err.code === 'SETTING_SECRET_FORBIDDEN',
  );
  assert.equal(countAppSettings(ctx.db), 0);
  assert.equal(events.length, 0);
});

test('updateWorkspaceSettings делает clamp, no-op rev и 409 при конфликте rev', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const events = [];
  const emit = (type, payload) => events.push({ type, payload });

  // No-op на пустой БД не пишет в БД, не поднимает rev и не шлёт SSE.
  const noopInit = updateWorkspaceSettings(ctx.db, { left_width: 260 }, { now: NOW, emit });
  assert.equal(noopInit.changed, false);
  assert.equal(noopInit.rev, 0);
  assert.equal(countAppSettings(ctx.db), 0);
  assert.equal(events.length, 0);

  // Значения вне границ зажимаются и сохраняются с rev=1.
  const clamped = updateWorkspaceSettings(ctx.db, {
    left_width: 100,
    right_width: 800,
    right_panel_open: false,
    active_right_tab: 'settings',
  }, { now: NOW, emit });
  assert.equal(clamped.changed, true);
  assert.equal(clamped.rev, 1);
  assert.deepEqual(clamped.settings, {
    left_width: 220,
    right_width: 520,
    right_panel_open: false,
    active_right_tab: 'settings',
  });
  assert.equal(events.length, 1);

  // Повторный PATCH, зажимающийся в те же значения, является no-op.
  const storedBefore = getSetting(ctx.db, UI_WORKSPACE_KEY);
  const noopClamp = updateWorkspaceSettings(ctx.db, { left_width: 50, right_width: 900 }, { now: NOW + 1000, emit });
  assert.equal(noopClamp.changed, false);
  assert.equal(noopClamp.rev, 1);
  assert.deepEqual(getSetting(ctx.db, UI_WORKSPACE_KEY), storedBefore);
  assert.equal(events.length, 1);

  // Конфликт rev -> 409 без записи и без SSE.
  assert.throws(
    () => updateWorkspaceSettings(ctx.db, { left_width: 300, expected_rev: 0 }, { now: NOW + 2000, emit }),
    (err) => err.statusCode === 409 && err.code === 'WORKSPACE_REV_CONFLICT',
  );
  assert.equal(events.length, 1);

  // Совпадающий rev + viewport_width применяет clamp под ширину экрана.
  const fitted = updateWorkspaceSettings(ctx.db, {
    left_width: 420,
    right_width: 520,
    right_panel_open: true,
    viewport_width: 900,
    rev: 1,
  }, { now: NOW + 3000, emit });
  assert.equal(fitted.changed, true);
  assert.equal(fitted.rev, 2);
  assert.deepEqual(fitted.settings, {
    left_width: 258,
    right_width: 260,
    right_panel_open: true,
    active_right_tab: 'settings',
  });
  assert.equal(events.length, 2);
});

test('SSE settings.updated эмитится строго после COMMIT и не эмитится при ошибке БД', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const seenInEmit = [];

  const res = updateWorkspaceSettings(ctx.db, { left_width: 310 }, {
    now: NOW,
    emit: (type, payload) => {
      // Читаем через независимое RO-подключение: к моменту emit транзакция уже обязана быть закоммичена.
      const reader = openReadOnlySnapshot(ctx.file);
      try {
        seenInEmit.push({ type, payload, persisted: getWorkspaceSettings(reader) });
      } finally {
        reader.close();
      }
    },
  });
  assert.equal(res.rev, 1);
  assert.equal(seenInEmit.length, 1);
  assert.equal(seenInEmit[0].type, 'settings.updated');
  assert.deepEqual(seenInEmit[0].payload, {
    scope: WORKSPACE_SSE_SCOPE,
    settings: { left_width: 310, right_width: 340, right_panel_open: true, active_right_tab: 'passport' },
    rev: 1,
  });
  assert.deepEqual(seenInEmit[0].persisted, {
    settings: { left_width: 310, right_width: 340, right_panel_open: true, active_right_tab: 'passport' },
    rev: 1,
  });

  // Ошибка записи (readOnly БД) откатывает транзакцию и не публикует SSE.
  const ro = openReadOnlySnapshot(ctx.file);
  t.after(() => ro.close());
  const roEvents = [];
  assert.throws(() => updateWorkspaceSettings(ro, { left_width: 320 }, {
    now: NOW,
    emit: (type, payload) => roEvents.push({ type, payload }),
  }));
  assert.equal(roEvents.length, 0);
});
