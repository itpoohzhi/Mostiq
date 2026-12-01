// Тесты единой идентичности: все кейсы self-resolution.json + приоритеты хранения и эпохи сессии.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openMemoryDatabase, getMeta, setMeta, getSetting, setSetting } from '../src/db.js';
import {
  resolveSelf, readMeUserId, readSessionEpoch, bumpSessionEpoch, writeIdentity, clearIdentity,
} from '../src/identity.js';

const CASES = JSON.parse(readFileSync(new URL('../src/self-resolution.json', import.meta.url), 'utf8'));

function memoryDb(t) {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  return db;
}

test('self-resolution.json: набор кейсов загружен полностью', () => {
  assert.ok(Array.isArray(CASES));
  assert.equal(CASES.length, 18);
  for (const c of CASES) {
    assert.equal(typeof c.name, 'string');
    assert.ok(Object.hasOwn(c, 'msg') && Object.hasOwn(c, 'meUserId') && Object.hasOwn(c, 'expected'));
  }
});

for (const c of CASES) {
  test(`resolveSelf: ${c.name}`, () => {
    assert.strictEqual(resolveSelf(c.msg, c.meUserId), c.expected);
  });
}

test('readMeUserId: пустая БД возвращает null', (t) => {
  const db = memoryDb(t);
  assert.equal(readMeUserId(db), null);
});

test('readMeUserId: fallback на meta.me_user_id', (t) => {
  const db = memoryDb(t);
  setMeta(db, 'me_user_id', 'meta-user');
  assert.equal(readMeUserId(db), 'meta-user');
});

test('readMeUserId: setting mm_me_user_id приоритетнее meta', (t) => {
  const db = memoryDb(t);
  setMeta(db, 'me_user_id', 'meta-user');
  setSetting(db, 'mm_me_user_id', 'setting-user');
  assert.equal(readMeUserId(db), 'setting-user');
});

test('readMeUserId: пустой/пробельный setting откатывается к meta', (t) => {
  const db = memoryDb(t);
  setMeta(db, 'me_user_id', 'meta-user');
  setSetting(db, 'mm_me_user_id', '');
  assert.equal(readMeUserId(db), 'meta-user');
  setSetting(db, 'mm_me_user_id', '   ');
  assert.equal(readMeUserId(db), 'meta-user');
});

test('readMeUserId: пустые значения в обоих источниках дают null', (t) => {
  const db = memoryDb(t);
  setSetting(db, 'mm_me_user_id', '  ');
  setMeta(db, 'me_user_id', '');
  assert.equal(readMeUserId(db), null);
});

test('writeIdentity: пишет setting и meta, возвращает written true', (t) => {
  const db = memoryDb(t);
  assert.deepEqual(writeIdentity(db, 'user-1'), { written: true });
  assert.equal(getSetting(db, 'mm_me_user_id', null), 'user-1');
  assert.equal(getMeta(db, 'me_user_id'), 'user-1');
  assert.equal(readMeUserId(db), 'user-1');
});

test('writeIdentity: чужая эпоха даёт STALE_SESSION_EPOCH и не трогает БД', (t) => {
  const db = memoryDb(t);
  writeIdentity(db, 'user-1');
  const result = writeIdentity(db, 'user-2', { epoch: 7, expectedEpoch: 6 });
  assert.deepEqual(result, { written: false, reason: 'STALE_SESSION_EPOCH' });
  assert.equal(readMeUserId(db), 'user-1');
  assert.equal(getMeta(db, 'me_user_id'), 'user-1');
});

test('writeIdentity: совпадающая эпоха разрешает запись', (t) => {
  const db = memoryDb(t);
  writeIdentity(db, 'user-1');
  assert.deepEqual(writeIdentity(db, 'user-2', { epoch: 3, expectedEpoch: 3 }), { written: true });
  assert.equal(readMeUserId(db), 'user-2');
});

test('clearIdentity: стирает setting и meta, поднимает эпоху', (t) => {
  const db = memoryDb(t);
  writeIdentity(db, 'user-1');
  const before = readSessionEpoch(db);
  const epoch = clearIdentity(db);
  assert.equal(epoch, before + 1);
  assert.equal(readSessionEpoch(db), epoch);
  assert.equal(getSetting(db, 'mm_me_user_id', null), null);
  assert.equal(getMeta(db, 'me_user_id'), '');
  assert.equal(readMeUserId(db), null);
});

test('readSessionEpoch/bumpSessionEpoch: старт с 0 и монотонный рост', (t) => {
  const db = memoryDb(t);
  assert.equal(readSessionEpoch(db), 0);
  assert.equal(bumpSessionEpoch(db), 1);
  assert.equal(bumpSessionEpoch(db), 2);
  assert.equal(clearIdentity(db), 3);
  assert.equal(readSessionEpoch(db), 3);
});

test('устаревшая запись после clearIdentity не воскрешает идентичность', (t) => {
  const db = memoryDb(t);
  writeIdentity(db, 'user-1');
  const observed = readSessionEpoch(db);
  clearIdentity(db);
  const stale = writeIdentity(db, 'user-1', { epoch: observed, expectedEpoch: readSessionEpoch(db) });
  assert.deepEqual(stale, { written: false, reason: 'STALE_SESSION_EPOCH' });
  assert.equal(readMeUserId(db), null);
});
