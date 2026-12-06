// UX-v19 REQ-05 (RC-4): WS-события прочтения, meUserId (readMeUserId) и безопасный deleteMmPost.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase } from '../src/db.js';
import { writeIdentity } from '../src/identity.js';
import { MmRealtimeClient } from '../src/mm-realtime.js';
import { REALTIME_READ_EVENTS, handleRealtimeReadEvent, readMeId } from '../src/mm-realtime-unread.js';
import { deleteMmPost, upsertMmPost } from '../src/mm-post-upsert.js';
import { markThreadViewed } from '../src/read-watermark.js';

const unread = (db, id) => db.prepare('SELECT unread_count AS v FROM threads WHERE id = ?').get(id)?.v;
const post = (id, extra = {}) => ({ id, channel_id: 'c1', user_id: 'u_anna', create_at: 1000, message: `msg ${id}`, ...extra });

class FakeWs {
  static last = null;
  listeners = new Map();
  constructor() { FakeWs.last = this; queueMicrotask(() => this.#fire('open', {})); }
  addEventListener(ev, fn) { this.listeners.set(ev, [...(this.listeners.get(ev) || []), fn]); }
  send() {}
  close() {}
  emitMessage(obj) { this.#fire('message', { data: JSON.stringify(obj) }); }
  #fire(ev, arg) { for (const fn of this.listeners.get(ev) || []) fn(arg); }
}

async function harness(t, now = 10_000) {
  const db = openMemoryDatabase();
  writeIdentity(db, 'u_me');
  const events = [];
  const client = new MmRealtimeClient({
    db, dataDir: '/tmp/mostiq-ux-v19-rt', WebSocketImpl: FakeWs, syncFn: async () => ({ ok: true }),
    mmUrl: 'https://mm.example.ru', mmToken: 'tok', emit: (type, payload) => events.push({ type, payload }), now: () => now,
  });
  await client.start();
  t.after(() => { client.stop(); db.close(); });
  const send = (event, data, extra = {}) => FakeWs.last.emitMessage({ event, seq: 1, data, ...extra });
  return { db, events, send, types: () => events.map((e) => e.type) };
}

describe('UX-v19 RC-4: meUserId и posted', () => {
  it('readMeId — канонический readMeUserId; свои WS-посты не непрочитанные, чужие — да', async (t) => {
    const h = await harness(t);
    assert.equal(readMeId(h.db), 'u_me');
    assert.equal(readMeId(null), '');
    h.send('posted', { post: JSON.stringify(post('p1', { create_at: 20_000 })) });
    h.send('posted', { post: JSON.stringify(post('p2', { root_id: 'p1', user_id: 'u_me', create_at: 20_001 })) });
    assert.equal(unread(h.db, 'p1'), 1, 'только чужой пост считается непрочитанным');
    h.send('posted', { post: JSON.stringify(post('p3', { root_id: 'p1', create_at: 20_002 })) });
    assert.equal(unread(h.db, 'p1'), 2);
    assert.ok(h.types().includes('channels.updated'), 'SSE-паритет: channels.updated на posted');
  });
});

describe('UX-v19 RC-4: события прочтения из Mattermost (другой клиент)', () => {
  it('REALTIME_READ_EVENTS перечисляет все четыре события', () => {
    assert.deepEqual([...REALTIME_READ_EVENTS].sort(), ['channel_viewed', 'multiple_channels_viewed', 'thread_read_changed', 'thread_updated']);
  });

  it('channel_viewed обнуляет канал, ставит watermark и шлёт channels.updated + threads.updated', async (t) => {
    const h = await harness(t);
    upsertMmPost(h.db, post('p1', { create_at: 20_000 }), { incrementUnread: true });
    assert.equal(unread(h.db, 'p1'), 1);
    h.send('channel_viewed', { channel_id: 'c1' });
    assert.equal(unread(h.db, 'p1'), 0);
    assert.equal(h.db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c1'").get()?.v ?? 0, 0, 'канал без строки в channels — watermark на thread');
    assert.equal(h.db.prepare("SELECT local_read_at AS v FROM threads WHERE id = 'p1'").get().v, 20_000);
    for (const type of ['channel_viewed', 'channels.updated', 'threads.updated']) assert.ok(h.types().includes(type), type);
  });

  it('multiple_channels_viewed: channel_times (объект или JSON-строка) гасит каждый канал', async (t) => {
    const h = await harness(t);
    h.db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c1','t1','O','a'), ('c2','t1','O','b')").run();
    upsertMmPost(h.db, post('p1', { channel_id: 'c1', create_at: 20_000 }), { incrementUnread: true });
    upsertMmPost(h.db, post('p2', { channel_id: 'c2', create_at: 20_000 }), { incrementUnread: true });
    h.send('multiple_channels_viewed', { channel_times: JSON.stringify({ c1: 25_000, c2: 26_000 }) });
    assert.equal(unread(h.db, 'p1'), 0);
    assert.equal(unread(h.db, 'p2'), 0);
    assert.equal(h.db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c2'").get().v, 26_000);
  });

  it('thread_read_changed: нулевые счётчики гасят тред; ненулевые — только threads.updated', async (t) => {
    const h = await harness(t);
    upsertMmPost(h.db, post('p1', { create_at: 20_000 }), { incrementUnread: true });
    h.send('thread_read_changed', { thread_id: 'p1', timestamp: 21_000, unread_replies: 2, unread_mentions: 0, channel_id: 'c1' });
    assert.equal(unread(h.db, 'p1'), 1, 'не гасим, пока сервер сообщает непрочитанное');
    assert.ok(h.types().includes('threads.updated'));
    h.send('thread_read_changed', { thread_id: 'p1', timestamp: 21_000, unread_replies: 0, unread_mentions: 0 });
    assert.equal(unread(h.db, 'p1'), 0);
    h.send('thread_read_changed', { thread_id: 'unknown', timestamp: 1, unread_replies: 0, unread_mentions: 0 });
  });

  it('thread_updated: thread как JSON-строка с нулевыми unread гасит тред, иначе не трогает', async (t) => {
    const h = await harness(t);
    upsertMmPost(h.db, post('p1', { create_at: 20_000 }), { incrementUnread: true });
    h.send('thread_updated', { thread: JSON.stringify({ id: 'p1', reply_count: 3, unread_replies: 3, unread_mentions: 0 }) });
    assert.equal(unread(h.db, 'p1'), 1);
    h.send('thread_updated', { thread: JSON.stringify({ id: 'p1', unread_replies: 0, unread_mentions: 0 }) });
    assert.equal(unread(h.db, 'p1'), 0);
    assert.equal(handleRealtimeReadEvent(h.db, { event: 'posted', data: {} }), false);
  });
});

describe('UX-v19 RC-4: безопасный deleteMmPost', () => {
  it('декремент только для непрочитанного чужого поста новее watermark; никогда не уходит в минус', () => {
    const db = openMemoryDatabase();
    writeIdentity(db, 'u_me');
    upsertMmPost(db, post('p1', { create_at: 1000 }), { incrementUnread: true });
    upsertMmPost(db, post('p2', { root_id: 'p1', create_at: 2000 }), { incrementUnread: true });
    upsertMmPost(db, post('p3', { root_id: 'p1', create_at: 3000 }), { incrementUnread: true });
    assert.equal(unread(db, 'p1'), 3);
    deleteMmPost(db, 'p3');
    assert.equal(unread(db, 'p1'), 2, 'удалён непрочитанный пост');
    markThreadViewed(db, 'p1', { now: 5000 });
    upsertMmPost(db, post('p4', { root_id: 'p1', create_at: 6000 }), { incrementUnread: true });
    assert.equal(unread(db, 'p1'), 1);
    deleteMmPost(db, 'p2');
    assert.equal(unread(db, 'p1'), 1, 'пост старее watermark уже был прочитан — не декрементим');
    deleteMmPost(db, 'p4');
    assert.equal(unread(db, 'p1'), 0);
    upsertMmPost(db, post('p5', { root_id: 'p1', user_id: 'u_me', create_at: 7000 }), { incrementUnread: true });
    deleteMmPost(db, 'p5');
    assert.equal(unread(db, 'p1'), 0, 'свой пост не декрементит');
    upsertMmPost(db, post('p6', { root_id: 'p1', create_at: 8000 }), { incrementUnread: false });
    deleteMmPost(db, 'p6');
    assert.equal(unread(db, 'p1'), 0, 'никогда не отрицательный');
    assert.equal(deleteMmPost(db, 'missing').deleted, false);
    db.close();
  });
});
