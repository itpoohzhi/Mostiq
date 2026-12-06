import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { createMuteRule, replay, threadDecision } from '../src/anti-noise.js';
import { buildInbox, threadView } from '../src/inbox.js';
import { ingestBundle } from '../src/ingest.js';
import { createLlmClient, enrichThread } from '../src/llm.js';
import { createEffortStripCache } from '../src/llm-reasoning.js';
import { collectIncompleteThreadIds, scheduleBackgroundThreadBackfill } from '../src/mm-thread-backfill.js';
import { updatePassport } from '../src/passport.js';
import { setTriage } from '../src/triage.js';
import { T0, seededDb, testDb } from './helpers.js';

function walkFiles(dir, exts, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'test' || ent.name === 'e2e') continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, exts, out);
    else if (exts.some((e) => ent.name.endsWith(e)) && !ent.name.includes('.test.')) out.push(full);
  }
  return out;
}

test('REQ-02: all 5 non-channel tabs resolve focus_post_id and centered window #50/1445', () => {
  const ctx = testDb();
  try {
    const posts = [];
    for (let i = 1; i <= 1445; i += 1) {
      posts.push({
        id: `p-${i}`,
        root_id: i === 1 ? '' : 'p-1',
        channel_id: 'c_dev',
        user_id: i === 50 ? 'u_anna' : 'u_bob',
        create_at: T0 + i * 1000,
        message: i === 50 ? 'Нужен ответ @me на этот вопрос #50' : `Сообщение номер ${i}`,
      });
    }
    posts.push({ id: 'p-dm-pinned', channel_id: 'c_dm', user_id: 'u_anna', create_at: T0 + 2_000_000, message: 'Закреп @me' });
    posts.push({ id: 'p-muted', channel_id: 'c_muted', user_id: 'u_anna', create_at: T0 + 3_000_000, message: 'Замьюченный @me' });

    ingestBundle(ctx.db, {
      meId: 'u_me',
      users: [{ id: 'u_me', username: 'me' }, { id: 'u_anna', username: 'anna' }, { id: 'u_bob', username: 'bob' }],
      channels: [
        { id: 'c_dev', type: 'O', name: 'dev', display_name: 'Dev' },
        { id: 'c_dm', type: 'D', name: 'u_me__u_anna' },
        { id: 'c_muted', type: 'O', name: 'muted-ch', display_name: 'Muted', is_muted: 1, notify_enabled: 0 },
      ],
      posts,
      threads: [],
    }, { now: T0 + 4_000_000 });

    setTriage(ctx.db, 'p-dm-pinned', { action: 'pin' }, { now: T0 + 4_000_010 });
    createMuteRule(ctx.db, { scope: 'channel', channelId: 'c_muted' }, { now: T0 + 4_000_015 });

    const tabs = ['needs_reply', 'mentions', 'active', 'pinned', 'muted'];
    for (const tab of tabs) {
      const box = buildInbox(ctx.db, { tab, now: T0 + 4_000_020 });
      assert.ok(box.items.length >= 1, `tab ${tab} must have >=1 thread`);
      for (const th of box.items) {
        assert.ok(th.focus_post_id, `tab ${tab} thread ${th.id} must have focus_post_id`);
      }
    }

    const view = threadView(ctx.db, 'p-1', { limit: 200, focusPostId: 'p-50', expandBursts: true });
    const postIds = view.items.flatMap((it) => (it.type === 'burst' ? it.posts.map((p) => p.id) : [it.post.id]));
    assert.equal(view.window_count, 200);
    assert.equal(view.focus_post_id, 'p-50');
    assert.equal(view.focus_found, true);
    assert.equal(view.has_more_before, false);
    assert.equal(view.has_more_after, true);
    assert.ok(postIds.includes('p-50'), 'window must include focused post p-50');

    const midView = threadView(ctx.db, 'p-1', { limit: 200, focusPostId: 'p-350', expandBursts: true });
    assert.equal(midView.window_count, 200);
    assert.equal(midView.focus_found, true);
    assert.equal(midView.has_more_before, true);
    assert.equal(midView.has_more_after, true);
  } finally {
    ctx.close();
  }
});

test('REQ-02: bounded bulk backfill <=20 and non-blocking background SSE thread_updated', async () => {
  const ctx = testDb();
  try {
    const posts = [];
    const channels = [{ id: 'c1', type: 'O', name: 'ch1', display_name: 'Ch1' }];
    for (let i = 1; i <= 25; i += 1) {
      posts.push({ id: `root-${i}`, channel_id: 'c1', user_id: 'u2', create_at: T0 + i * 1000, message: `msg ${i}` });
    }
    ingestBundle(ctx.db, {
      meId: 'u1',
      users: [{ id: 'u1', username: 'me' }, { id: 'u2', username: 'u2' }],
      channels,
      posts,
      threads: [],
    }, { now: T0 + 100_000 });
    ctx.db.prepare('UPDATE threads SET reply_count = 3').run();

    const incomplete = collectIncompleteThreadIds(ctx.db, 20);
    assert.equal(incomplete.length, 20);

    const emitted = [];
    const requests = [];
    const promise = scheduleBackgroundThreadBackfill({
      db: ctx.db,
      threadId: 'root-1',
      mmUrl: 'https://mm.sberdevices.ru',
      token: 'secret-tok',
      emit: (type, payload) => emitted.push({ type, ...payload }),
      fetchImpl: async (url, init = {}) => {
        requests.push({ url: String(url), method: init.method || 'GET' });
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              order: ['root-1', 'root-1-r2'],
              posts: {
                'root-1': { id: 'root-1', channel_id: 'c1', user_id: 'u2', create_at: T0 + 1000, message: 'msg 1', reply_count: 1 },
                'root-1-r2': { id: 'root-1-r2', root_id: 'root-1', channel_id: 'c1', user_id: 'u1', create_at: T0 + 2000, message: 'reply 2' },
              },
            };
          },
        };
      },
    });
    assert.ok(promise instanceof Promise);
    await promise;
    assert.ok(requests.every((r) => r.method === 'GET'));
    assert.ok(emitted.some((ev) => ev.type === 'thread_updated' && ev.thread_id === 'root-1'));
  } finally {
    ctx.close();
  }
});

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');

function assertConsentedMmSend(file, src) {
  const clean = stripComments(src);
  assert.equal(/\bmethod\s*[:=]\s*['"`](PUT|PATCH|DELETE)['"`]/i.test(clean), false, `Forbidden non-POST method in ${file}`);
  assert.ok(/\/api\/v4\/posts\b/.test(clean) && /\bmethod\s*:\s*['"`]POST['"`]/.test(clean), `${file} must fix POST /api/v4/posts`);
  assert.equal(/\/api\/v4\/(?!posts\b)/i.test(clean), false, `${file} may only target /api/v4/posts`);
  assert.ok(/confirmed\s*===\s*true/.test(clean), `${file} must require confirmed === true`);
  assert.ok(/\bconfirm_token\b/.test(clean), `${file} must enforce two-phase confirm_token`);
  assert.ok(/x-mostiq-send-consent/i.test(clean), `${file} must verify X-Mostiq-Send-Consent`);
  assert.ok(/\bMM_SEND_IPC_SECRET\b/.test(clean), `${file} must require MM_SEND_IPC_SECRET`);
  assert.ok(/\bassertConfirmedMmWrite\b/.test(clean), `${file} must guard write with assertConfirmedMmWrite`);
}

function assertConsentedMmReaction(file, src) {
  const clean = stripComments(src);
  assert.equal(/\bmethod\s*[:=]\s*['"`](PUT|PATCH)['"`]/i.test(clean), false, `Forbidden PUT/PATCH in ${file}`);
  assert.ok(/\/api\/v4\/reactions\b/.test(clean) && /\bmethod\s*:\s*['"`]POST['"`]/.test(clean), `${file} must fix POST /api/v4/reactions`);
  assert.ok(/\/api\/v4\/users\/\$\{[^}]+\}\/posts\/\$\{[^}]+\}\/reactions\/\$\{[^}]+\}/.test(clean) && /\bmethod\s*:\s*['"`]DELETE['"`]/.test(clean), `${file} must fix DELETE user post reaction`);
  assert.ok(/confirmed\s*===\s*true/.test(clean), `${file} must require confirmed === true`);
  assert.ok(/\bconfirm_token\b/.test(clean), `${file} must enforce two-phase confirm_token`);
  assert.ok(/x-mostiq-send-consent/i.test(clean), `${file} must verify X-Mostiq-Send-Consent`);
  assert.ok(/\bMM_SEND_IPC_SECRET\b/.test(clean), `${file} must require MM_SEND_IPC_SECRET`);
  assert.ok(/\bassertConfirmedMmWrite\b/.test(clean), `${file} must guard write with assertConfirmedMmWrite`);
}

test('RO invariant (OPEN-01/AD-001): non-GET /api/v4/ calls require explicit send/reaction/presence allowlist', () => {
  const root = resolve(import.meta.dirname, '../../..');
  const coreSrcDir = join(root, 'packages/mostiq-core/src');
  const mmSendFile = join(coreSrcDir, 'mm-send.js');
  const mmReactionsFile = join(coreSrcDir, 'mm-reactions.js');
  const mmPresenceFile = join(coreSrcDir, 'mm-presence.js');
  const nonGetRe = /\bmethod\s*[:=]\s*['"`](POST|PUT|PATCH|DELETE)['"`]/i;
  const mmWriteCall = /\/api\/v4\/[^\n]{0,160}\bmethod\s*[:=]\s*['"`](POST|PUT|PATCH|DELETE)['"`]/i;
  const files = [
    ...walkFiles(coreSrcDir, ['.js', '.mjs']),
    ...walkFiles(join(root, 'apps/desktop/src'), ['.ts', '.tsx', '.js']),
    ...walkFiles(join(root, 'apps/desktop/electron'), ['.mjs', '.cjs', '.js']),
  ];
  let checkedMmSend = false;
  for (const file of files) {
    let src = readFileSync(file, 'utf8');
    if (file === join(coreSrcDir, 'mm-allowlist.js')) {
      // Декларации маршрутов не являются сетевыми вызовами; фактический fetch остаётся под общим запретом.
      src = src.replace(/\{ id: 'users_status_ids', method: 'POST', segments: \['api', 'v4', 'users', 'status', 'ids'\], query: \{\} \},/, '')
        .replace(/\{ id: 'users_me_status', method: 'PUT', segments: \['api', 'v4', 'users', 'me', 'status'\], query: \{\} \},/, '');
    }
    if (file === join(coreSrcDir, 'api-presence.js')) {
      const clean = stripComments(src);
      assert.equal(/\bfetch(?:Impl)?\s*\(/.test(clean), false, 'HTTP presence делегирует запросы сервису');
      assert.ok(/assertConfirmedMmWrite\(/.test(clean));
      assert.ok(/scope: 'presence'/.test(clean));
      continue;
    }
    if (file === mmSendFile) {
      assertConsentedMmSend(file, src);
      checkedMmSend = true;
      continue;
    }
    if (file === mmReactionsFile) {
      assertConsentedMmReaction(file, src);
      continue;
    }
    if (file === mmPresenceFile) {
      const clean = stripComments(src);
      assert.equal(/\bfetch\s*\(|node:http|node:https/.test(clean), false, 'mm-presence.js не должен обходить mmRequest');
      const calls = [...clean.matchAll(/mmRequest\([^,]+,\s*'([^']+)',\s*'([^']+)'/g)]
        .map((match) => `${match[1]} ${match[2]}`);
      assert.deepEqual(calls, [
        'POST /api/v4/users/status/ids', 'POST /api/v4/users/ids',
        'PUT /api/v4/users/me/status', 'DELETE /api/v4/users/me/status/custom',
        'PUT /api/v4/users/me/status/custom',
      ], 'Presence имеет только явные операции чтения и обновления своего статуса');
      const presenceApi = readFileSync(join(coreSrcDir, 'api-presence.js'), 'utf8');
      assert.ok(/assertConfirmedMmWrite\(/.test(presenceApi));
      assert.ok(/scope: 'presence'/.test(presenceApi));
      assert.ok(presenceApi.indexOf('assertConfirmedMmWrite(') < presenceApi.indexOf('presence.setMyStatus('));
      continue;
    }
    if (file.endsWith('mm-user-hydrate.js')) {
      const clean = stripComments(src);
      assert.equal(/\b(PUT|PATCH|DELETE)\b/.test(clean), false, `Forbidden write method in ${file}`);
      assert.equal(/\/api\/v4\/(?!users\/ids\b)/.test(clean), false, `Forbidden non-users/ids /api/v4/ call in ${file}`);
      continue;
    }
    if (file.endsWith('mm-ro.js') || file.endsWith('mm-thread-backfill.js') || file.endsWith('mm-session.js')) {
      assert.equal(nonGetRe.test(src), false, `Forbidden non-GET in MM client module ${file}`);
    }
    if (file.startsWith(coreSrcDir)) {
      const clean = stripComments(src);
      assert.equal(/\/api\/v4\//.test(clean) && nonGetRe.test(clean), false, `Forbidden non-GET /api/v4/ call in ${file}`);
    }
    assert.equal(mmWriteCall.test(src), false, `Forbidden non-GET /api/v4/ call in ${file}`);
  }
  assert.equal(checkedMmSend, true, 'Isolated mm-send.js must be scanned and verified');
});

test('REQ-03: non-effort HTTP 400 fails immediately without stripping reasoning or poisoning stripCache', async () => {
  const stripCache = createEffortStripCache();
  let calls = 0;
  const client = createLlmClient({
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'test-model',
    stripCache,
    reasoningEffort: 'low',
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 400, async text() { return '{"error":"context_length_exceeded: max tokens 4096"}'; } };
    },
  });

  await assert.rejects(() => client.chat({ messages: [{ role: 'user', content: 'hi' }] }), /400/);
  assert.equal(calls, 1, 'non-effort 400 must not trigger retry-strip');
  assert.equal(stripCache.shouldStrip('http://127.0.0.1:1234/v1', 'test-model', 'low'), false);
});

test('title_locked=1 protects title from LLM enrich & 4-level mute works with Explain/dry-run Replay', async () => {
  const ctx = seededDb();
  try {
    updatePassport(ctx.db, 'p1', { title: 'Ручной заголовок', title_locked: 1 }, { now: T0 + 2_000_000 });
    const mockClient = {
      async chat() {
        return { model: 'm-fast', content: JSON.stringify({ title: 'LLM Title Override', gist: 'Синхронное саммари', pain_points: ['Блокер'], status: 'triaged' }) };
      },
    };
    const res = await enrichThread(ctx.db, 'p1', { client: mockClient, force: true, now: T0 + 3_000_000 });
    assert.equal(res.title_protected, true);
    assert.equal(res.title_applied, false);
    assert.equal(res.passport.title, 'Ручной заголовок');

    const r1 = createMuteRule(ctx.db, { scope: 'channel', channelId: 'c_dev' }, { now: T0 + 3_100_000 });
    const r2 = createMuteRule(ctx.db, { scope: 'user_global', userId: 'u_anna', unmute_override: true }, { now: T0 + 3_200_000 });
    const dec = threadDecision(ctx.db, 'p1', { now: T0 + 3_300_000 });
    assert.equal(typeof dec.hidden, 'boolean');
    assert.ok(Array.isArray(dec.candidates) && dec.candidates.length >= 2);
    const rep = replay([r1, r2], { channelId: 'c_dev', threadId: 'p1', userId: 'u_anna' }, { now: T0 + 3_300_000 });
    assert.equal(typeof rep.hidden, 'boolean');
  } finally {
    ctx.close();
  }
});
