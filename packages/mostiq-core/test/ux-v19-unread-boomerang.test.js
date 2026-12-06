// UX-v19 REQ-05: корневые причины «бумеранга» непрочитанных — RC-1 (ЛС), RC-2 (sync/исторические посты), RC-3 (CRT refresh).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase } from '../src/db.js';
import { writeIdentity } from '../src/identity.js';
import { markCrtThreadViewed, materializeCrtThreads, normalizeCrtThread } from '../src/crt-projection.js';
import { upsertMmPost, upsertMmPostsBatch } from '../src/mm-post-upsert.js';
import { markChannelViewed, markThreadViewed } from '../src/read-watermark.js';

const unread = (db, id) => db.prepare('SELECT unread_count AS v FROM threads WHERE id = ?').get(id)?.v;
const threadLra = (db, id) => db.prepare('SELECT local_read_at AS v FROM threads WHERE id = ?').get(id)?.v;
const crt = (db, id) => db.prepare('SELECT unread, unread_replies, unread_mentions, local_read_at FROM mm_crt_threads WHERE thread_id = ?').get(id);
const post = (id, extra = {}) => ({ id, channel_id: 'c1', user_id: 'u_anna', create_at: 1000, message: `msg ${id}`, ...extra });

function crtItem(id, { channel = 'c1', replies = 2, mentions = 0, lastReplyAt = 1000 } = {}) {
  return normalizeCrtThread({
    id, channel_id: channel, reply_count: 3, unread_replies: replies, unread_mentions: mentions, is_following: true,
    last_reply_at: lastReplyAt, last_post_at: lastReplyAt, post: { id, channel_id: channel, create_at: 500, user_id: 'u_anna', message: 'root' },
  }, 't1');
}

describe('UX-v19 RC-1: просмотр треда ЛС гасит весь канал', () => {
  it('DM: все threads/mm_crt_threads канала и channels.local_read_at', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c_dm','','D','u_me__u_anna'), ('c_other','t1','O','dev')").run();
    db.prepare(`INSERT INTO threads(id,channel_id,last_post_at,unread_count) VALUES
      ('dmA','c_dm',1000,2), ('dmB','c_dm',2000,1), ('other','c_other',3000,4)`).run();
    db.prepare(`INSERT INTO mm_crt_threads(thread_id,channel_id,last_reply_at,last_post_at,unread,unread_replies,unread_mentions)
      VALUES('dmA','c_dm',1000,1000,3,2,1), ('dmB','c_dm',2000,2000,1,1,0), ('other','c_other',3000,3000,4,4,0)`).run();
    const res = markThreadViewed(db, 'dmA', { now: 5000 });
    assert.equal(res.is_dm, true);
    assert.equal(unread(db, 'dmA'), 0);
    assert.equal(unread(db, 'dmB'), 0, 'соседний тред ЛС тоже прочитан');
    assert.equal(unread(db, 'other'), 4, 'чужой канал не затронут');
    for (const id of ['dmA', 'dmB']) {
      assert.deepEqual({ ...crt(db, id) }, { unread: 0, unread_replies: 0, unread_mentions: 0, local_read_at: 5000 });
    }
    assert.equal(crt(db, 'other').unread_replies, 4);
    assert.equal(db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c_dm'").get().v, 5000);
    assert.equal(db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c_other'").get().v, 0);
    db.close();
  });

  it('не-ЛС канал: гасится только выбранный тред, канал не трогаем', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c1','t1','O','dev')").run();
    db.prepare("INSERT INTO threads(id,channel_id,last_post_at,unread_count) VALUES('a','c1',1000,2), ('b','c1',2000,3)").run();
    markThreadViewed(db, 'a', { now: 5000 });
    assert.equal(unread(db, 'a'), 0);
    assert.equal(unread(db, 'b'), 3);
    assert.equal(db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c1'").get().v, 0);
    db.close();
  });

  it('тред только в mm_crt_threads не даёт 404; отсутствие в обеих таблицах — 404', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO mm_crt_threads(thread_id,channel_id,last_reply_at,last_post_at,unread,unread_replies) VALUES('only_crt','c1',4000,3000,2,2)").run();
    const res = markThreadViewed(db, 'only_crt', { now: 1 });
    assert.equal(res.ok, true);
    assert.equal(res.crt_updated, true);
    assert.deepEqual({ ...crt(db, 'only_crt') }, { unread: 0, unread_replies: 0, unread_mentions: 0, local_read_at: 4000 });
    assert.throws(() => markThreadViewed(db, 'missing'), (e) => e.status === 404);
    db.close();
  });

  it('watermark монотонен: max(now, upTo, last_*_at, existing); меньший now его не снижает', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO threads(id,channel_id,last_post_at,unread_count) VALUES('a','c1',1000,1)").run();
    markThreadViewed(db, 'a', { now: 5000 });
    markThreadViewed(db, 'a', { now: 3000 });
    assert.equal(threadLra(db, 'a'), 5000);
    markThreadViewed(db, 'a', { now: 100, upTo: 9000 });
    assert.equal(threadLra(db, 'a'), 9000);
    db.close();
  });

  it('markChannelViewed: watermark канала, обнуление threads и CRT', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c1','t1','O','dev')").run();
    db.prepare("INSERT INTO threads(id,channel_id,last_post_at,unread_count) VALUES('a','c1',8000,2), ('b','c1',1000,0)").run();
    db.prepare("INSERT INTO mm_crt_threads(thread_id,channel_id,last_reply_at,last_post_at,unread,unread_replies) VALUES('a','c1',8500,8000,2,2)").run();
    const res = markChannelViewed(db, 'c1', { now: 5000 });
    assert.equal(res.updated_threads, 1);
    assert.equal(res.updated_crt, 1);
    assert.equal(res.local_read_at, 8500, 'watermark не ниже максимума last_*_at канала');
    assert.equal(unread(db, 'a'), 0);
    assert.equal(crt(db, 'a').unread_replies, 0);
    assert.equal(db.prepare("SELECT local_read_at AS v FROM channels WHERE id = 'c1'").get().v, 8500);
    assert.equal(markChannelViewed(db, '').ok, false);
    db.close();
  });
});

describe('UX-v19 RC-2: sync / reconnect / исторические посты не раздувают unread', () => {
  it('upsertMmPostsBatch с incrementUnread:false (sync, hello, /mm/sync) оставляет 0', () => {
    const db = openMemoryDatabase();
    upsertMmPostsBatch(db, [post('p1'), post('p2', { root_id: 'p1', create_at: 2000 })], { incrementUnread: false });
    assert.equal(unread(db, 'p1'), 0);
    db.close();
  });

  it('live-пост новее watermark увеличивает unread, старее/равный — нет, свой — нет', () => {
    const db = openMemoryDatabase();
    writeIdentity(db, 'u_me');
    upsertMmPost(db, post('p1'), { incrementUnread: true });
    assert.equal(unread(db, 'p1'), 1);
    markThreadViewed(db, 'p1', { now: 5000 });
    assert.equal(unread(db, 'p1'), 0);
    upsertMmPost(db, post('p2', { root_id: 'p1', create_at: 4000 }), { incrementUnread: true });
    upsertMmPost(db, post('p3', { root_id: 'p1', create_at: 5000 }), { incrementUnread: true });
    assert.equal(unread(db, 'p1'), 0, 'исторические посты (create_at <= local_read_at) не бумерангят');
    upsertMmPost(db, post('p4', { root_id: 'p1', create_at: 6000, user_id: 'u_me' }), { incrementUnread: true });
    assert.equal(unread(db, 'p1'), 0, 'свой пост (meId из readMeUserId) не непрочитанный');
    upsertMmPost(db, post('p5', { root_id: 'p1', create_at: 6001 }), { incrementUnread: true });
    assert.equal(unread(db, 'p1'), 1, 'действительно новый пост увеличивает unread');
    db.close();
  });

  it('watermark канала (просмотр ЛС/канала) тоже отсекает исторические посты', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c1','t1','O','dev')").run();
    markChannelViewed(db, 'c1', { now: 7000 });
    upsertMmPost(db, post('p1', { create_at: 6000 }), { incrementUnread: true });
    assert.equal(unread(db, 'p1'), 0);
    upsertMmPost(db, post('p2', { create_at: 7001 }), { incrementUnread: true });
    assert.equal(unread(db, 'p2'), 1);
    db.close();
  });
});

describe('UX-v19 RC-3: CRT refresh не затирает локально прочитанное', () => {
  it('повторный materializeCrtThreads с устаревшими серверными unread сохраняет 0 и local_read_at', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c1','t1','O','dev')").run();
    const posts = [{ id: 'th1', channel_id: 'c1', create_at: 500, user_id: 'u_anna', message: 'root' }];
    materializeCrtThreads(db, [crtItem('th1', { replies: 2, mentions: 1 })], { posts, teamId: 't1', now: 2000 });
    assert.equal(crt(db, 'th1').unread_replies, 2);
    markThreadViewed(db, 'th1', { now: 5000 });
    materializeCrtThreads(db, [crtItem('th1', { replies: 2, mentions: 1 })], { posts, teamId: 't1', now: 6000 });
    assert.deepEqual({ ...crt(db, 'th1') }, { unread: 0, unread_replies: 0, unread_mentions: 0, local_read_at: 5000 });
    materializeCrtThreads(db, [crtItem('th1', { replies: 1, mentions: 0, lastReplyAt: 9000 })], { posts, teamId: 't1', now: 10_000 });
    assert.equal(crt(db, 'th1').unread_replies, 1, 'ответ новее watermark принимается');
    assert.equal(crt(db, 'th1').local_read_at, 5000);
    db.close();
  });

  it('новая CRT-строка в уже прочитанном канале не воскрешает unread', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c_dm','','D','u_me__u_anna')").run();
    markChannelViewed(db, 'c_dm', { now: 5000 });
    materializeCrtThreads(db, [crtItem('dm1', { channel: 'c_dm', replies: 3 })], { teamId: '', now: 6000 });
    assert.equal(crt(db, 'dm1').unread_replies, 0);
    db.close();
  });

  it('markCrtThreadViewed ставит local_read_at = max(last_reply_at, last_post_at, now)', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO mm_crt_threads(thread_id,channel_id,last_reply_at,last_post_at,unread,unread_replies) VALUES('x','c1',4000,3000,2,2)").run();
    assert.equal(markCrtThreadViewed(db, 'x', 1000), true);
    assert.equal(crt(db, 'x').local_read_at, 4000);
    assert.equal(markCrtThreadViewed(db, 'x', 9000), false);
    assert.equal(crt(db, 'x').local_read_at, 9000);
    assert.equal(markCrtThreadViewed(db, 'missing'), false);
    db.close();
  });
});
