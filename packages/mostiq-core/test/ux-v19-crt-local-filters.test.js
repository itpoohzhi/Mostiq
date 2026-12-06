// UX-v19 REQ-06: source=local + crt_tab (Все/Непрочитанные/Избранные) по post-watermark unread; обратная совместимость tab=muted.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase } from '../src/db.js';
import { buildInbox } from '../src/inbox.js';
import { createCoreServer } from '../src/server.js';
import { upsertMmPost } from '../src/mm-post-upsert.js';
import { markThreadViewed } from '../src/read-watermark.js';
import { api } from './helpers.js';

const post = (id, extra = {}) => ({ id, channel_id: 'c1', user_id: 'u_anna', create_at: 1000, message: `msg ${id}`, ...extra });
const ids = (res) => res.items.map((i) => i.thread_id).sort();
const local = (db, crtTab) => buildInbox(db, { tab: 'threads', source: 'local', crtTab, now: 20_000 });

function seed() {
  const db = openMemoryDatabase();
  db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c1','t1','O','dev'), ('c_dm','','D','u_me__u_anna')").run();
  for (const id of ['a', 'b']) {
    upsertMmPost(db, post(id), { incrementUnread: false });
    upsertMmPost(db, post(`${id}2`, { root_id: id, create_at: 2000 }), { incrementUnread: false });
  }
  upsertMmPost(db, post('c'), { incrementUnread: false });
  db.prepare("UPDATE threads SET unread_count = 3 WHERE id = 'a'").run();
  db.prepare("INSERT INTO triage_state(thread_id,status,pinned) VALUES('b','inbox',1)").run();
  return db;
}

describe('UX-v19 REQ-06: source=local + crt_tab работают без MM CRT', () => {
  it('all: треды с ответами (c без ответов не входит); unreads: unread_count > 0; favorites: закреплённые', () => {
    const db = seed();
    assert.deepEqual(ids(local(db, 'all')), ['a', 'b']);
    assert.deepEqual(ids(local(db, 'unreads')), ['a']);
    assert.deepEqual(ids(local(db, 'favorites')), ['b']);
    db.close();
  });

  it('unreads считается по watermark: просмотренный тред исчезает, новый live-пост возвращает его', () => {
    const db = seed();
    markThreadViewed(db, 'a', { now: 5000 });
    assert.deepEqual(ids(local(db, 'unreads')), []);
    upsertMmPost(db, post('a3', { root_id: 'a', create_at: 4000 }), { incrementUnread: true });
    assert.deepEqual(ids(local(db, 'unreads')), [], 'пост старее watermark не воскрешает unread');
    upsertMmPost(db, post('a4', { root_id: 'a', create_at: 9000 }), { incrementUnread: true });
    assert.deepEqual(ids(local(db, 'unreads')), ['a']);
    assert.equal(local(db, 'unreads').crt_source, 'local');
    db.close();
  });
});

describe('UX-v19 REQ-05/06: HTTP-контракты', () => {
  async function boot(t) {
    const db = seed();
    const srv = createCoreServer({ db, dataDir: '/tmp/mostiq-ux-v19-http', token: 'tok', now: () => 7000 });
    const events = [];
    srv.clients.add({ id: 'fake', res: { write: (chunk) => events.push(String(chunk)) } });
    const port = await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve(srv.server.address().port)));
    t.after(() => { srv.server.close(); db.close(); });
    return { db, events, base: `http://127.0.0.1:${port}` };
  }
  const sawEvent = (events, type) => events.some((chunk) => chunk.startsWith(`event: ${type}\n`));

  it('GET /inbox?tab=muted остаётся 200 (CLI/MCP совместимость), source=local&crt_tab=unreads тоже', async (t) => {
    const h = await boot(t);
    assert.equal((await api(h.base, 'tok', '/api/v1/inbox?tab=muted')).status, 200);
    const res = await api(h.base, 'tok', '/api/v1/inbox?tab=threads&source=local&crt_tab=unreads');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items.map((i) => i.thread_id), ['a']);
  });

  it('POST /threads/:id/view: watermark, threads.updated; ЛС дополнительно channels.updated; 404 для неизвестного', async (t) => {
    const h = await boot(t);
    upsertMmPost(h.db, post('d1', { channel_id: 'c_dm' }), { incrementUnread: true });
    upsertMmPost(h.db, post('d2', { channel_id: 'c_dm', create_at: 1500 }), { incrementUnread: true });
    const plain = await api(h.base, 'tok', '/api/v1/threads/a/view', { method: 'POST' });
    assert.equal(plain.status, 200);
    assert.equal(h.db.prepare("SELECT local_read_at AS v FROM threads WHERE id = 'a'").get().v, 7000);
    assert.ok(sawEvent(h.events, 'threads.updated'));
    assert.ok(!sawEvent(h.events, 'channels.updated'), 'не-ЛС: channels.updated не нужен');
    const dm = await api(h.base, 'tok', '/api/v1/threads/d1/view', { method: 'POST', body: { up_to: 9000 } });
    assert.equal(dm.status, 200);
    assert.equal(h.db.prepare("SELECT unread_count AS v FROM threads WHERE id = 'd2'").get().v, 0, 'RC-1: весь ЛС-канал прочитан');
    assert.equal(h.db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c_dm'").get().v, 9000);
    assert.ok(sawEvent(h.events, 'channels.updated'));
    assert.equal((await api(h.base, 'tok', '/api/v1/threads/missing/view', { method: 'POST' })).status, 404);
  });

  it('POST /channels/:id/view: markChannelViewed + channels.updated и threads.updated', async (t) => {
    const h = await boot(t);
    const res = await api(h.base, 'tok', '/api/v1/channels/c1/view', { method: 'POST' });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(h.db.prepare("SELECT unread_count AS v FROM threads WHERE id = 'a'").get().v, 0);
    assert.ok(h.db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c1'").get().v >= 7000);
    assert.ok(sawEvent(h.events, 'channels.updated'));
    assert.ok(sawEvent(h.events, 'threads.updated'));
  });
});
