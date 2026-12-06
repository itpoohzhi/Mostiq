import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { seededDb, api, T0 } from './helpers.js';
import { prepareMmSend, MmSendConsentStore } from '../src/mm-send.js';
import { startServer, SSE_EVENT_TYPES } from '../src/server.js';
import { readSnapshotSlice } from '../src/crt-slice.js';
import { updateUiSettingsV2 } from '../src/ui-settings.js';
import { WALLPAPER_MODES } from '../src/ui-presets.js';
import { SIX_MONTHS_MS, WORKER_DEFAULTS, runWorkerChannelStep } from '../src/indexer-worker.js';
import { DEFAULT_INDEXER_BUDGETS, createIndexerService } from '../src/indexer.js';
import { buildIndexProgress } from '../src/indexer-progress.js';
import { openMemoryDatabase } from '../src/db.js';

const mismatch = (e) => e.status === 400 && e.code === 'MM_ROOT_CHANNEL_MISMATCH';
const sign = (p) => createHmac('sha256', 'test-secret')
  .update(`${p.confirm_token}:${p.channel_id}:${p.root_id}:${p.text_sha256}`).digest('hex');

test('REQ-02: standalone fallback, aliases, parent thread и проверка канала', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const { db } = ctx;
  db.prepare("INSERT INTO posts(id,channel_id,thread_id,user_id,create_at,message) VALUES('solo','c_dev','','u_anna',1,'solo')").run();
  const prep = prepareMmSend(db, { threadId: 'solo', text: 'ответ' });
  assert.equal(prep.channel_id, 'c_dev'); assert.equal(prep.root_id, 'solo');
  assert.equal(prepareMmSend(db, { thread_id: 'p2', text: 'ответ' }).root_id, 'p1');
  assert.throws(() => prepareMmSend(db, { thread_id: 'solo', channel_id: 'c_dm', text: 'x' }), mismatch);
  assert.throws(() => prepareMmSend(db, { thread_id: 'missing', text: 'x' }),
    (e) => e.status === 404 && e.code === 'MM_THREAD_NOT_FOUND');
  assert.throws(() => prepareMmSend(db, { thread_id: 'p1', reply_to_post_id: 'p6', text: 'x' }), mismatch);
  const alias = prepareMmSend(db, { threadId: 'solo', replyToPostId: ' solo ', text: 'x' });
  assert.equal(alias.reply_to_post_id, 'solo');
});

test('REQ-02: одноразовая привязка reply_to_post_id', () => {
  const store = new MmSendConsentStore();
  const issued = store.issue({ channel_id: 'c', root_id: 'r', text_sha256: 'sha', reply_to_post_id: ' p ' });
  assert.equal(store.consume(issued.confirm_token, { reply_to_post_id: 'q' }), null);
  assert.equal(store.consume(issued.confirm_token), null);
  const next = store.issue({ channel_id: 'c', root_id: 'r', text_sha256: 'sha', reply_to_post_id: ' p ' });
  assert.equal(store.consume(next.confirm_token, { reply_to_post_id: ' p ' }).reply_to_post_id, 'p');
});

test('REQ-02/07/09: HTTP send, HMAC из четырёх полей, UI settings и health', async (t) => {
  const ctx = seededDb();
  const sent = [];
  const srv = await startServer({
    db: ctx.db, dataDir: ctx.dir, env: { MM_SEND_IPC_SECRET: 'test-secret', MM_DISABLE_STARTUP_LLM_PROBE: '1' },
    mmSendFetch: async (url, init) => {
      const body = JSON.parse(init.body); sent.push(body);
      assert.equal(new URL(url).pathname, '/api/v4/posts');
      assert.equal(init.method, 'POST');
      return Response.json({ id: 'sent' + sent.length, ...body, user_id: 'u_me', create_at: T0 + 999999 });
    },
  });
  t.after(async () => { await srv.close(); ctx.close(); });
  for (const route of ['/api/v1/threads/p1/send', '/api/v1/channels/c_dev/send']) {
    const prepare = async () => (await api(srv.url, srv.token, '/api/v1/mm/send/prepare', {
      method: 'POST', body: { thread_id: 'p1', reply_to_post_id: 'p2', text: 'ответ' },
    })).body;
    const forged = await prepare();
    const bad = await api(srv.url, srv.token, route, {
      method: 'POST', headers: { 'x-mostiq-send-consent': sign(forged) },
      body: { ...forged, reply_to_post_id: 'p3', confirmed: true, text: 'ответ' },
    });
    assert.equal(bad.status, 403); assert.equal(bad.body.error, 'MM_SEND_CONSENT_REQUIRED');
    assert.equal(sent.length, route.includes('/threads/') ? 0 : 1);
    const good = await prepare();
    const result = await api(srv.url, srv.token, route, {
      method: 'POST', headers: { 'x-mostiq-send-consent': sign(good) },
      body: { ...good, confirmed: true, text: 'ответ' },
    });
    assert.equal(result.status, 200);
    assert.deepEqual(sent.at(-1), { channel_id: 'c_dev', root_id: 'p1', message: 'ответ', props: { reply_to_post_id: 'p2' } });
  }
  for (const mode of ['sage', 'sand', 'lavender', 'sky']) {
    const result = await api(srv.url, srv.token, '/api/v1/settings/ui', {
      method: 'PATCH', body: { schema_version: 2, appearance: { wallpaper_mode: mode } },
    });
    assert.equal(result.status, 200);
    assert.equal(result.body.settings.appearance.wallpaper_mode, mode);
  }
  const health = await api(srv.url, srv.token, '/api/v1/health');
  assert.equal(health.status, 200); assert.equal(health.body.read_only_mm, true);
  assert.equal(health.body.mm_write_policy, 'confirmed_ipc_only');
  const expectedProgress = srv.indexer.getProgress();
  const { cutoff_at: actualCutoffAt, ...actualProgress } = health.body.index_progress;
  const { cutoff_at: expectedCutoffAt, ...restExpectedProgress } = expectedProgress;
  assert.equal(typeof actualCutoffAt, 'number');
  assert.equal(typeof expectedCutoffAt, 'number');
  assert.ok(Math.abs(actualCutoffAt - expectedCutoffAt) <= 1000);
  assert.deepEqual(actualProgress, restExpectedProgress);
  assert.ok(SSE_EVENT_TYPES.includes('index.progress'));
});

test('REQ-04: CRT берёт автора треда при отсутствующем или пустом авторе root', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const db = ctx.db;
  db.prepare("INSERT INTO mm_crt_threads(thread_id,channel_id,root_post_id) VALUES('p1','c_dev','p1')").run();
  db.prepare("INSERT INTO crt_page_snapshot(snapshot_id,pos,query_hash,thread_id,activity_at,expires_at) VALUES('snap',1,'q','p1',1,9999999999999)").run();
  db.prepare("UPDATE threads SET author_id='u_anna' WHERE id='p1'").run();
  for (const missing of [false, true]) {
    if (missing) db.prepare("DELETE FROM posts WHERE id='p1'").run();
    else db.prepare("UPDATE posts SET user_id='' WHERE id='p1'").run();
    const row = readSnapshotSlice(db, 'snap', 0, 10).items[0];
    assert.equal(row.author_id, 'u_anna'); assert.equal(row.author_name, 'Анна Иванова');
  }
});

test('REQ-07: SSOT содержит ровно семь wallpaper modes', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  for (const mode of ['sage', 'sand', 'lavender', 'sky']) {
    assert.equal(updateUiSettingsV2(ctx.db, { appearance: { wallpaper_mode: mode } }).settings.appearance.wallpaper_mode, mode);
  }
  const expected = ['gray', 'theme', 'sage', 'sand', 'lavender', 'sky', 'off'];
  assert.deepEqual(WALLPAPER_MODES, expected);
  const raw = readFileSync(new URL('../src/ui-presets.json', import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(raw).wallpaperModes, expected);
  assert.equal(raw.trim().split('\n').length, 1);
});

test('REQ-09: cutoff отсекает старые посты и завершает полную страницу', async () => {
  assert.equal(SIX_MONTHS_MS, 180 * 24 * 60 * 60 * 1000);
  assert.equal(WORKER_DEFAULTS.cutoffMs, SIX_MONTHS_MS);
  assert.equal(DEFAULT_INDEXER_BUDGETS.cutoffMs, SIX_MONTHS_MS);
  const channel = 'abcdefghijklmnopqrstuvwxyz';
  const posts = [99, 100, 101].map((at) => ({ id: 'p' + at, channel_id: channel, create_at: at, message: 'x', user_id: 'u' }));
  const committed = [];
  const result = await runWorkerChannelStep({
    cursor: { channel_id: channel }, mmUrl: 'https://mm.example.test', cutoffAt: 100,
    budgets: { perPage: 3 }, pacing: false,
    fetchImpl: async () => Response.json({ order: posts.map((p) => p.id), posts: Object.fromEntries(posts.map((p) => [p.id, p])) }),
    commitPage: async (msg) => { committed.push(msg); return { ok: true }; },
  });
  assert.equal(result.cursor.phase, 'complete'); assert.equal(committed.length, 1);
  assert.equal(committed[0].cutoffAt, 100);
  assert.deepEqual(committed[0].posts.map((p) => p.create_at), [101, 100]);
});

test('REQ-09: точный DTO прогресса и события commit/stop', async (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const events = [];
  const service = createIndexerService({ db: ctx.db, budgets: { cutoffMs: 0 } });
  service.setEmitter((type, body) => events.push({ type, body }));
  await service.commitPage({ posts: [], cutoffAt: T0 + 1,
    cursorPatch: { channel_id: 'c_dev', phase: 'complete' } });
  assert.deepEqual(service.getProgress(), {
    active: false, phase: 'idle', indexed_posts: 6, total_posts: 6,
    done_channels: 1, total_channels: 3, percent: 33, cutoff_at: T0 + 1, current_channel: '',
  });
  ctx.db.prepare("UPDATE index_channel_cursor SET phase='degraded'").run();
  const running = buildIndexProgress(ctx.db, { phase: 'running', current_channel: 'Разработка' }, T0 + 1);
  assert.equal(running.active, true); assert.equal(running.current_channel, 'Разработка');
  assert.equal(running.done_channels, 1);
  await service.stop();
  assert.deepEqual(events.map((e) => e.type), ['index.progress', 'index.progress']);
  assert.equal(events.at(-1).body.phase, 'stopped');
  assert.equal(service.getStatus().cutoff_at, T0 + 1);
  const empty = openMemoryDatabase(); t.after(() => empty.close());
  assert.equal(buildIndexProgress(empty).percent, 100);
});

test('REQ-09: закрытая БД возвращает DTO прогресса с нулевыми счётчиками', () => {
  const closedDb = openMemoryDatabase();
  closedDb.close();
  assert.doesNotThrow(() => buildIndexProgress(closedDb, { phase: 'stopped' }, 100));
  assert.deepEqual(buildIndexProgress(closedDb, { phase: 'stopped' }, 100), {
    active: false, phase: 'stopped', indexed_posts: 0, total_posts: 0,
    done_channels: 0, total_channels: 0, percent: 100, cutoff_at: 100, current_channel: '',
  });
});

test('REQ-02: оба обработчика send сохраняют reply и отклоняют подмену без HTTP-сокета', async (t) => {
  const { registerRealtimeLlmRoutes } = await import('../src/api-realtime-llm.js');
  const { registerChannelFeedRoutes } = await import('../src/api-channel-feed.js');
  const ctx = seededDb(); t.after(ctx.close);
  const sent = [];
  const deps = { db: ctx.db, dataDir: ctx.dir, env: { MM_SEND_IPC_SECRET: 'test-secret' },
    mmSendFetch: async (url, init) => {
      const body = JSON.parse(init.body); sent.push(body);
      return Response.json({ ...body, id: 'direct' + sent.length, user_id: 'u_me', create_at: T0 });
    } };
  const handlers = [registerRealtimeLlmRoutes(deps).mmSend, registerChannelFeedRoutes(deps).channelSend];
  for (const [i, handler] of handlers.entries()) {
    const prepare = () => prepareMmSend(ctx.db, { thread_id: 'p1', text: 'x', reply_to_post_id: 'p2' });
    const forged = prepare();
    await assert.rejects(handler({ params: [i ? 'c_dev' : 'p1'],
      body: { ...forged, text: 'x', confirmed: true, reply_to_post_id: 'p3' },
      req: { headers: { 'x-mostiq-send-consent': sign(forged) } } }),
    (e) => e.status === 403 && e.code === 'MM_SEND_CONSENT_REQUIRED');
    assert.equal(sent.length, i);
    const good = prepare();
    const result = await handler({ params: [i ? 'c_dev' : 'p1'],
      body: { ...good, text: 'x', confirmed: true },
      req: { headers: { 'x-mostiq-send-consent': sign(good) } } });
    assert.equal(result.status, 200);
    assert.deepEqual(sent.at(-1).props, { reply_to_post_id: 'p2' });
  }
});

test('REQ-09: buildIndexProgress не учитывает старые complete-курсоры до старта текущего цикла', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const { db } = ctx;
  db.prepare("INSERT OR REPLACE INTO index_channel_cursor(channel_id, phase, updated_at) VALUES('c_dev', 'complete', 1000)").run();
  const stale = buildIndexProgress(db, { phase: 'running', cycle_started_at: 2000 }, 0);
  assert.equal(stale.done_channels, 0);
  assert.equal(stale.percent, 0);
  db.prepare("UPDATE index_channel_cursor SET updated_at = 2500 WHERE channel_id = 'c_dev'").run();
  const fresh = buildIndexProgress(db, { phase: 'running', cycle_started_at: 2000 }, 0);
  assert.equal(fresh.done_channels, 1);
});
