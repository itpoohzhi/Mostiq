import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase } from '../src/db.js';
import { markCrtThreadViewed, materializeCrtThreads, normalizeCrtThread } from '../src/crt-projection.js';
import { markThreadViewed } from '../src/thread-view.js';
import { createHandlers, matchRoute } from '../src/api.js';
import { createCoreServer } from '../src/server.js';

describe('thread-view & POST /api/v1/threads/:id/view (REQ-04)', () => {
  it('clears threads.unread_count and mm_crt_threads.unread, updates channel_stats, emits SSE, is idempotent', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('ch1','t1','O','support')").run();
    const norm = normalizeCrtThread({
      id: 'th1', channel_id: 'ch1', reply_count: 12, unread_replies: 2, unread_mentions: 1,
      is_following: true, last_reply_at: 1000,
      post: { id: 'th1', channel_id: 'ch1', create_at: 1000, user_id: 'u1', message: 'hi' },
    }, 't1');
    materializeCrtThreads(db, [norm], {
      posts: [{ id: 'th1', channel_id: 'ch1', create_at: 1000, user_id: 'u1', message: 'hi' }],
      teamId: 't1',
    });
    db.prepare("UPDATE threads SET unread_count = 5 WHERE id = 'th1'").run();

    const emitted = [];
    const res1 = markThreadViewed(db, 'th1', { emit: (t, p) => emitted.push({ t, p }) });
    assert.equal(res1.unread_count, 0);
    assert.equal(res1.was_unread, 5);
    assert.equal(res1.crt_updated, true);
    assert.equal(db.prepare('SELECT unread_count FROM threads WHERE id=?').get('th1').unread_count, 0);
    assert.equal(db.prepare('SELECT unread FROM mm_crt_threads WHERE thread_id=?').get('th1').unread, 0);
    assert.equal(db.prepare('SELECT unread_count FROM channel_stats WHERE channel_id=?').get('ch1').unread_count, 0);
    assert.ok(emitted.some((e) => e.t === 'thread_updated' && e.p.unread_count === 0));

    const emitted2 = [];
    const res2 = markThreadViewed(db, 'th1', { emit: (t, p) => emitted2.push({ t, p }) });
    assert.equal(res2.was_unread, 0);
    assert.equal(res2.crt_updated, false);
    assert.equal(emitted2.length, 0);
    assert.equal(markCrtThreadViewed(db, 'missing'), false);
    db.close();
  });

  it('rejects 401 without Bearer token, 404 unknown thread, 200 valid POST /api/v1/threads/:id/view', async (t) => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('ch1','t1','O','ops')").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_post_at) VALUES('th1','ch1',3,4,1000)").run();
    const srv = createCoreServer({ db, dataDir: '/tmp/mostiq-test-view', token: 'secret-tok' });
    const port = await new Promise((resolve) => {
      srv.server.listen(0, '127.0.0.1', () => resolve(srv.server.address().port));
    });
    t.after(() => { srv.server.close(); db.close(); });

    const r401 = await fetch(`http://127.0.0.1:${port}/api/v1/threads/th1/view`, { method: 'POST' });
    assert.equal(r401.status, 401);

    const m = matchRoute('/api/v1/threads/missing/view', 'POST');
    assert.equal(m.route.name, 'viewThread');
    const handlers = createHandlers({ db, dataDir: '/tmp/mostiq-test-view', now: () => 1000, emit: () => {}, env: {} });
    assert.throws(() => handlers.viewThread({ params: ['missing'] }), (e) => e.status === 404);

    const r200 = await fetch(`http://127.0.0.1:${port}/api/v1/threads/th1/view`, {
      method: 'POST',
      headers: { authorization: 'Bearer secret-tok', 'content-type': 'application/json' },
    });
    assert.equal(r200.status, 200);
    const body = await r200.json();
    assert.equal(body.unread_count, 0);
  });
});
