import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { startServer } from '../src/index.js';
import { resetReactionRateLimitForTest } from '../src/mm-reactions.js';
import { saveMmSession } from '../src/mm-session.js';
import { seededDb, api } from './helpers.js';

const signConsent = (secret, { confirm_token, channel_id, root_id = '', text_sha256 }) =>
  createHmac('sha256', secret).update(`${confirm_token}:${channel_id}:${root_id}:${text_sha256}`).digest('hex');

test('W2-A: mm-reactions prepare -> execute (POST & DELETE) with fail-closed HMAC, single-use token, and SSE', async (t) => {
  resetReactionRateLimitForTest();
  const ctx = seededDb();
  const calls = [];
  const srv = await startServer({
    db: ctx.db,
    dataDir: ctx.dir,
    env: { ...process.env, MM_SEND_IPC_SECRET: 'react-sec-1' },
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null });
      if (String(url).includes('/api/v4/users/me')) {
        return { ok: true, status: 200, async json() { return { id: 'u_me', username: 'me' }; }, async text() { return '{}'; } };
      }
      return { ok: true, status: 200, async json() { return { user_id: 'u_me', post_id: 'p1', emoji_name: '+1' }; }, async text() { return '{}'; } };
    },
  });
  t.after(async () => { await srv.close(); ctx.close(); resetReactionRateLimitForTest(); });

  await saveMmSession(ctx.db, ctx.dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-mm' }, {
    fetchImpl: async () => ({ ok: true, status: 200, async json() { return { id: 'u_me', username: 'me' }; } }),
  });

  const prep = await api(srv.url, srv.token, '/api/v1/mm/reactions/prepare', {
    method: 'POST',
    body: { post_id: 'p1', emoji_name: 'thumbsup', action: 'add' },
  });
  assert.equal(prep.status, 200);
  assert.equal(prep.body.emoji_name, '+1');
  assert.ok(prep.body.confirm_token);

  const badHmac = await api(srv.url, srv.token, '/api/v1/mm/reactions/execute', {
    method: 'POST',
    headers: { 'x-mostiq-send-consent': 'deadbeef' },
    body: { post_id: 'p1', emoji_name: '+1', action: 'add', confirm_token: prep.body.confirm_token, confirmed: true },
  });
  assert.equal(badHmac.status, 403);

  const prep2 = await api(srv.url, srv.token, '/api/v1/mm/reactions/prepare', {
    method: 'POST',
    body: { post_id: 'p1', emoji_name: 'thumbsup', action: 'add' },
  });
  const sig2 = signConsent('react-sec-1', prep2.body);
  const execAdd = await api(srv.url, srv.token, '/api/v1/mm/reactions/execute', {
    method: 'POST',
    headers: { 'x-mostiq-send-consent': sig2 },
    body: { post_id: 'p1', emoji_name: '+1', action: 'add', confirm_token: prep2.body.confirm_token, confirmed: true },
  });
  assert.equal(execAdd.status, 200);
  assert.equal(execAdd.body.reactions.length, 1);
  assert.equal(execAdd.body.reactions[0].emoji_name, '+1');
  assert.equal(execAdd.body.reactions[0].me, true);
  assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/v4/reactions')));

  const replay = await api(srv.url, srv.token, '/api/v1/mm/reactions/execute', {
    method: 'POST',
    headers: { 'x-mostiq-send-consent': sig2 },
    body: { post_id: 'p1', emoji_name: '+1', action: 'add', confirm_token: prep2.body.confirm_token, confirmed: true },
  });
  assert.equal(replay.status, 403);

  const prepDel = await api(srv.url, srv.token, '/api/v1/mm/reactions/prepare', {
    method: 'POST',
    body: { post_id: 'p1', emoji_name: '+1', action: 'remove' },
  });
  const sigDel = signConsent('react-sec-1', prepDel.body);
  const execDel = await api(srv.url, srv.token, '/api/v1/mm/reactions/execute', {
    method: 'POST',
    headers: { 'x-mostiq-send-consent': sigDel },
    body: { post_id: 'p1', emoji_name: '+1', action: 'remove', confirm_token: prepDel.body.confirm_token, confirmed: true },
  });
  assert.equal(execDel.status, 200);
  assert.equal(execDel.body.reactions.length, 0);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.includes('/users/u_me/posts/p1/reactions/%2B1')));

  const expectedSha = createHash('sha256').update('reaction:add:p1:+1').digest('hex');
  assert.equal(prep2.body.text_sha256, expectedSha);
});

test('F-001/F-003/F-005: assertConfirmedMmWrite fail-closed на неизвестный scope и %2F, normalizeEmojiName безопасен к prototype', async () => {
  const { assertConfirmedMmWrite } = await import('../src/mm-ro.js');
  const { normalizeEmojiName } = await import('../src/emoji-aliases.js');
  assert.throws(
    () => assertConfirmedMmWrite('https://mm.sberdevices.ru/api/v4/posts', { method: 'DELETE', confirmed: true, scope: null }),
    (e) => e.status === 403 && e.code === 'MM_WRITE_FORBIDDEN',
  );
  assert.throws(
    () => assertConfirmedMmWrite('https://mm.sberdevices.ru/api/v4/users/u1%2Fadmin/posts/p1/reactions/fire', { method: 'DELETE', confirmed: true, scope: 'reaction' }),
    (e) => e.status === 403 && e.code === 'MM_WRITE_PATH_FORBIDDEN',
  );
  assert.equal(normalizeEmojiName('constructor'), 'constructor');
  assert.equal(normalizeEmojiName('__proto__'), '__proto__');
});
