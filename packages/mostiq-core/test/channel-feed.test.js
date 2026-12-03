import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startServer } from '../src/index.js';
import { saveMmSession } from '../src/mm-session.js';
import { seededDb, api, T0 } from './helpers.js';

const signConsent = (secret, { confirm_token, channel_id, root_id = '', text_sha256 }) =>
  createHmac('sha256', secret).update(`${confirm_token}:${channel_id}:${root_id}:${text_sha256}`).digest('hex');

test('W2-B: channel posts chronological feed, channel root post send, thread notifications & filter=replied', async (t) => {
  const ctx = seededDb();
  const sentCalls = [];
  const srv = await startServer({
    db: ctx.db,
    dataDir: ctx.dir,
    env: { ...process.env, MM_SEND_IPC_SECRET: 'chan-sec-1' },
    fetchImpl: async (url, init) => {
      sentCalls.push({ url: String(url), method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null });
      if (String(url).includes('/api/v4/users/me')) {
        return { ok: true, status: 200, async json() { return { id: 'u_me', username: 'me' }; }, async text() { return '{}'; } };
      }
      return {
        ok: true, status: 201,
        async json() { return { id: 'p_new_root', channel_id: 'c_dev', root_id: '', user_id: 'u_me', message: 'Root msg', create_at: Date.now() }; },
        async text() { return '{}'; },
      };
    },
  });
  t.after(async () => { await srv.close(); ctx.close(); });

  await saveMmSession(ctx.db, ctx.dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-mm' }, {
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return { id: 'u_me', username: 'me' }; } }),
  });

  const feedRes = await api(srv.url, srv.token, '/api/v1/channels/c_dev/posts?limit=50');
  assert.equal(feedRes.status, 200);
  assert.equal(feedRes.body.channel_id, 'c_dev');
  assert.ok(Array.isArray(feedRes.body.posts) && feedRes.body.posts.length >= 1);
  for (let i = 1; i < feedRes.body.posts.length; i += 1) {
    assert.ok(feedRes.body.posts[i].create_at >= feedRes.body.posts[i - 1].create_at);
  }

  const prep = await api(srv.url, srv.token, '/api/v1/mm/send/prepare', {
    method: 'POST', body: { channel_id: 'c_dev', text: 'Root msg' },
  });
  assert.equal(prep.status, 200);
  assert.equal(prep.body.channel_id, 'c_dev');
  assert.equal(prep.body.root_id, '');

  const sig = signConsent('chan-sec-1', prep.body);
  const sendRes = await api(srv.url, srv.token, '/api/v1/channels/c_dev/send', {
    method: 'POST',
    headers: { 'x-mostiq-send-consent': sig },
    body: { confirm_token: prep.body.confirm_token, confirmed: true, text: 'Root msg' },
  });
  assert.equal(sendRes.status, 200);
  assert.ok(sentCalls.some((c) => c.method === 'POST' && c.url.endsWith('/api/v4/posts') && c.body?.root_id === ''));

  const notifPatch = await api(srv.url, srv.token, '/api/v1/threads/p1/notifications', {
    method: 'PATCH', body: { notify_enabled: 0, sound_enabled: 0 },
  });
  assert.equal(notifPatch.status, 200);
  assert.equal(notifPatch.body.notify_enabled, 0);

  ctx.db.prepare('INSERT OR IGNORE INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at, last_post_at, last_reply_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('th_single', 'c_dev', 'th_single', 'u_me', 'Single no replies', 0, T0 + 1000, T0 + 9_999_999, 0, T0 + 9_999_999);
  ctx.db.prepare('INSERT OR IGNORE INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at, last_post_at, last_reply_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run('th_replied_newer', 'c_dev', 'th_replied_newer', 'u_me', 'Newer reply', 3, T0 + 1000, T0 + 5_000_000, T0 + 12_000_000, T0 + 12_000_000);

  const replied = await api(srv.url, srv.token, '/api/v1/channels/c_dev/threads?filter=replied');
  assert.equal(replied.status, 200);
  assert.equal(replied.body.threads.some((th) => th.id === 'th_single'), false);
  assert.equal(replied.body.threads[0].id, 'th_replied_newer');
});
