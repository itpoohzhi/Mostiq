// W0-10 (red до Wave 1): REQ-07/REQ-08 через createHandlers().inbox — вкладка «Треды».
// Контракт (AD-002/AD-003): tab=threads (CRT-снапшот и local) отдаёт tab_counts {all, unreads, favorites}
// и unread_total; source=local обходит mm_crt_threads; три crt_tab меняют items;
// заголовок алерт-треда берётся из attachments[0].title; tab=all_threads не меняется.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers } from '../src/api.js';
import { materializeCrtThreads, normalizeCrtThread } from '../src/crt-projection.js';
import { testDb, T0 } from './helpers.js';

const TEAM = 'team0000000000000000000001';
const NOW = T0 + 1_000_000;
const EXPECTED_COUNTS = { all: 3, unreads: 2, favorites: 1 };

// reply_count 0,0,1,3,12; unread у r1 и r12; pinned у r3.
const FIXTURE = [
  { id: 'z1', replies: 0, lastReply: 0, lastPost: 900 },
  { id: 'z2', replies: 0, lastReply: 0, lastPost: 800 },
  { id: 'r1', replies: 1, lastReply: 3000, lastPost: 700, unread: 1 },
  { id: 'r3', replies: 3, lastReply: 2000, lastPost: 600, pinned: true },
  { id: 'r12', replies: 12, lastReply: 1000, lastPost: 500, unread: 2 },
];

function seedChannel(db, id = 'c_crt', name = 'CRT') {
  db.prepare(`INSERT OR IGNORE INTO channels(id, team_id, type, name, display_name, resolved_display_name, updated_at)
    VALUES(?, ?, 'O', ?, ?, ?, ?)`).run(id, TEAM, name, name, name, T0);
}

function seedThreads(db, rows, { crtIds = null } = {}) {
  seedChannel(db);
  const crt = [];
  for (const r of rows) {
    db.prepare(`INSERT INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at,
      last_post_at, unread_count, is_following, last_reply_at, updated_at)
      VALUES(?, 'c_crt', ?, 'u_anna', ?, ?, ?, ?, ?, 1, ?, ?)`)
      .run(r.id, r.id, `Тред ${r.id}`, r.replies, r.lastPost, r.lastPost, r.unread || 0, r.lastReply, T0);
    if (r.pinned) db.prepare("INSERT INTO triage_state(thread_id, status, pinned, updated_at) VALUES(?, 'inbox', 1, ?)").run(r.id, T0);
    if (crtIds && !crtIds.includes(r.id)) continue;
    crt.push(normalizeCrtThread({
      id: r.id, channel_id: 'c_crt', reply_count: r.replies, is_following: true,
      last_reply_at: r.lastReply, last_post_at: r.lastPost, unread_replies: r.unread || 0, unread_mentions: 0,
    }, TEAM));
  }
  if (crtIds !== null || crt.length) materializeCrtThreads(db, crt, { teamId: TEAM, now: T0 });
}

function makeDb(t, { crt, crtIds = null, rows = FIXTURE }) {
  const ctx = testDb();
  t.after(ctx.close);
  seedThreads(ctx.db, rows, { crtIds });
  if (!crt) ctx.db.exec('DELETE FROM mm_crt_threads');
  return ctx.db;
}

function inbox(db, params) {
  const handlers = createHandlers({ db, dataDir: '/tmp/mostiq-test-thread-tabs', now: () => NOW, emit: () => {}, env: {} });
  const res = handlers.inbox({ query: new URLSearchParams(params) });
  assert.equal(res.status, 200);
  return res.body;
}

const ids = (body) => body.items.map((i) => i.thread_id).sort();

for (const [label, crt] of [['CRT-снапшот (mm_crt_threads)', true], ['local-путь без CRT', false]]) {
  test(`tab=threads, ${label}: tab_counts {all:3, unreads:2, favorites:1} и unread_total`, (t) => {
    const db = makeDb(t, { crt });
    const body = inbox(db, { tab: 'threads' });
    assert.deepEqual(body.tab_counts, EXPECTED_COUNTS);
    assert.equal(body.unread_total, 2);
    assert.deepEqual(ids(body), ['r1', 'r12', 'r3']);
  });

  test(`tab=threads, ${label}: счётчики не зависят от активного crt_tab`, (t) => {
    const db = makeDb(t, { crt });
    for (const crtTab of ['all', 'unreads', 'favorites']) {
      const body = inbox(db, { tab: 'threads', crt_tab: crtTab });
      assert.deepEqual(body.tab_counts, EXPECTED_COUNTS, `crt_tab=${crtTab}`);
      assert.equal(body.unread_total, 2, `crt_tab=${crtTab}`);
    }
  });

  test(`tab=threads, ${label}: три crt_tab меняют items, reply_count >= 1`, (t) => {
    const db = makeDb(t, { crt });
    const all = inbox(db, { tab: 'threads', crt_tab: 'all' });
    const unreads = inbox(db, { tab: 'threads', crt_tab: 'unreads' });
    const favorites = inbox(db, { tab: 'threads', crt_tab: 'favorites' });
    assert.deepEqual(ids(all), ['r1', 'r12', 'r3']);
    assert.deepEqual(ids(unreads), ['r1', 'r12']);
    assert.deepEqual(ids(favorites), ['r3']);
    for (const item of [...all.items, ...unreads.items, ...favorites.items]) {
      assert.ok(item.reply_count >= 1, `${item.thread_id}: reply_count >= 1`);
    }
  });
}

test('source=local при непустом CRT обходит mm_crt_threads: crt_source local, zero_reply 0', (t) => {
  // В CRT-проекции только r1: local-выборка обязана вернуть и r3/r12, которых нет в CRT.
  const db = makeDb(t, { crt: true, crtIds: ['z1', 'r1'] });
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM mm_crt_threads').get().c > 0, 'CRT непуст');

  const viaCrt = inbox(db, { tab: 'threads' });
  assert.equal(viaCrt.crt_source, 'mm_crt', 'без source=local работает CRT-снапшот');
  assert.deepEqual(ids(viaCrt), ['r1']);

  const local = inbox(db, { tab: 'threads', source: 'local' });
  assert.equal(local.crt_source, 'local');
  const zeroReply = local.items.filter((i) => i.reply_count === 0).length;
  assert.equal(zeroReply, 0, 'zero_reply = 0');
  assert.deepEqual(ids(local), ['r1', 'r12', 'r3']);
  assert.deepEqual(local.tab_counts, EXPECTED_COUNTS);
  assert.equal(local.unread_total, 2);
});

test('source=local: три crt_tab меняют items (local-путь при непустом CRT)', (t) => {
  const db = makeDb(t, { crt: true, crtIds: ['r1'] });
  assert.deepEqual(ids(inbox(db, { tab: 'threads', source: 'local', crt_tab: 'all' })), ['r1', 'r12', 'r3']);
  assert.deepEqual(ids(inbox(db, { tab: 'threads', source: 'local', crt_tab: 'unreads' })), ['r1', 'r12']);
  assert.deepEqual(ids(inbox(db, { tab: 'threads', source: 'local', crt_tab: 'favorites' })), ['r3']);
});

test('tab=all_threads без изменений: сообщения без ответов видны, tab_counts/unread_total не добавляются', (t) => {
  const db = makeDb(t, { crt: true });
  for (const params of [{ tab: 'all_threads' }, { tab: 'all_threads', source: 'local' }]) {
    const body = inbox(db, params);
    assert.equal(body.crt_source, 'all_threads');
    assert.deepEqual(ids(body), ['r1', 'r12', 'r3', 'z1', 'z2']);
    assert.equal('tab_counts' in body, false, 'tab_counts только для tab=threads');
    assert.equal('unread_total' in body, false, 'unread_total только для tab=threads');
  }
});

function seedAlertThread(db, { id, message, props, type, replies = 1 }) {
  seedChannel(db, 'c_alert', 'GD-WebAccess-alerts');
  db.prepare(`INSERT INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at,
    last_post_at, unread_count, is_following, last_reply_at, updated_at)
    VALUES(?, 'c_alert', ?, 'u_anna', '', ?, ?, ?, 0, 1, ?, ?)`).run(id, id, replies, T0, T0 + 10, T0 + 10, T0);
  const add = db.prepare(`INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, update_at, message, message_lower, type, props_json)
    VALUES(?, ?, 'c_alert', 'u_anna', ?, ?, ?, ?, ?, ?)`);
  add.run(id, id, T0, T0, message, message.toLowerCase(), type, JSON.stringify(props));
  if (replies > 0) add.run(`${id}_re`, id, T0 + 10, T0 + 10, 'ответ в треде', 'ответ в треде', '', '{}');
}

test('корень с пустым message и attachments[0].title → title заголовка треда = att.title', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  seedAlertThread(ctx.db, {
    id: 'alert1', message: '', type: 'slack_attachment',
    props: { attachments: [{ color: 'good', title: '[RESOLVED] X', text: 'cpu ok' }] },
  });
  for (const params of [{ tab: 'threads', source: 'local' }, { tab: 'all_threads' }]) {
    const item = inbox(ctx.db, params).items.find((i) => i.thread_id === 'alert1');
    assert.ok(item, `alert1 в выдаче ${JSON.stringify(params)}`);
    assert.equal(item.title, '[RESOLVED] X');
  }
});

test('корень с непустым message сохраняет прежний заголовок, att.title его не подменяет', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  seedAlertThread(ctx.db, {
    id: 'plain1', message: 'Обычный текст корня', type: '', replies: 0,
    props: { attachments: [{ title: 'Не должен попасть в заголовок' }] },
  });
  const item = inbox(ctx.db, { tab: 'all_threads' }).items.find((i) => i.thread_id === 'plain1');
  assert.ok(item);
  assert.equal(item.title, 'Обычный текст корня');
});
