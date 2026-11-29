import test from 'node:test';
import assert from 'node:assert/strict';
import { search } from '../src/search.js';
import { setManualTitle } from '../src/passport.js';
import { seededDb, T0 } from './helpers.js';

test('trigram-поиск (>=3 символов) группирует по тредам', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const res = search(ctx.db, 'линковки');
  assert.equal(res.mode, 'fts_trigram');
  assert.equal(res.groups.length, 1);
  assert.equal(res.groups[0].thread_id, 'p1');
  assert.equal(res.groups[0].matches[0].post_id, 'p1');
  assert.match(res.groups[0].matches[0].snippet, /\[линковки\]/);
});

test('короткий запрос (<3 символов) идёт через LIKE', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const res = search(ctx.db, 'PR');
  assert.equal(res.mode, 'like');
  assert.equal(res.groups.length, 1);
  assert.equal(res.groups[0].thread_id, 'p6');
  const cyrillic = search(ctx.db, 'да');
  assert.equal(cyrillic.mode, 'like');
  assert.ok(cyrillic.groups.some((g) => g.thread_id === 'p1'));
});

test('пустой запрос и отсутствие совпадений', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  assert.deepEqual(search(ctx.db, '   '), { query: '', mode: 'empty', total: 0, groups: [] });
  const none = search(ctx.db, 'квантовыйтелепорт');
  assert.equal(none.groups.length, 0);
  assert.equal(none.total, 0);
});

test('заголовок группы берётся из паспорта, сортировка по свежести', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  setManualTitle(ctx.db, 'p1', 'Инцидент сборки', { now: T0 + 10 });
  const res = search(ctx.db, 'сборк');
  const group = res.groups.find((g) => g.thread_id === 'p1');
  assert.equal(group.title, 'Инцидент сборки');
  assert.ok(group.matches.length >= 2);
  const multi = search(ctx.db, 'готов');
  assert.equal(multi.groups[0].thread_id, 'p7');
});
