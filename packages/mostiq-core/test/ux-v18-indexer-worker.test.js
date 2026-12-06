// UX-v18 REQ-04: FTS5 триггеры/дедуп, persistent node:worker_threads, backfill → incremental, hydration, retry degraded.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { migrate } from '../src/schema.js';
import { applySchemaV4, INLINE_REBUILD_MAX } from '../src/schema-v4.js';
import { repairFts, ftsStatus } from '../src/fts-repair.js';
import { createIndexerService } from '../src/indexer.js';
import { createSupervisor } from '../src/indexer-supervisor.js';
import { buildIndexProgress } from '../src/indexer-progress.js';
import { assertAllowed } from '../src/mm-allowlist.js';
import { createMmClient } from '../src/indexer-mm-client.js';
import { withBusyRetry } from '../src/db-busy-retry.js';

const TEAM = 'team0000000000000000000001';
const mid = (prefix, n) => prefix + n.toString(36).padStart(26 - prefix.length, '0');
const tmp = () => mkdtempSync(path.join(tmpdir(), 'mostiq-v18-'));
const waitFor = async (fn, ms = 20_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 40)); }
  throw new Error(`waitFor timeout: ${fn}`);
};

function legacyFtsDb(dir, posts, dups = 1000) {
  const { db } = openDatabase({ dataDir: dir });
  for (const n of ['posts_fts_ai', 'posts_fts_au', 'posts_fts_ad']) db.exec(`DROP TRIGGER IF EXISTS ${n}`);
  db.exec('DROP TABLE posts_fts');
  db.exec("CREATE VIRTUAL TABLE posts_fts USING fts5(post_id UNINDEXED, thread_id UNINDEXED, message_lower, tokenize='trigram')");
  db.exec('DROP TABLE fts_repair_state');
  const ins = db.prepare('INSERT INTO posts(id,thread_id,channel_id,create_at,message,message_lower) VALUES(?,?,?,?,?,?)');
  const fts = db.prepare('INSERT INTO posts_fts(post_id,thread_id,message_lower) VALUES(?,?,?)');
  db.exec('BEGIN');
  for (let i = 0; i < posts; i += 1) { ins.run(`p${i}`, 't1', 'c1', i, `msg ${i}`, `msg ${i}`); fts.run(`p${i}`, 't1', `msg ${i}`); }
  for (let i = 0; i < dups; i += 1) fts.run(`p${i % posts}`, 't1', `msg ${i % posts}`); // залежавшиеся дубли
  db.exec('COMMIT');
  return db;
}
const count = (db, sql) => Number(db.prepare(sql).get().n);

test('FTS v4: триггеры держат 1:1 (rowid = seq) на INSERT / UPDATE / DELETE', (t) => {
  const dir = tmp(); const { db } = openDatabase({ dataDir: dir });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ins = db.prepare('INSERT INTO posts(id,thread_id,message,message_lower) VALUES(?,?,?,?)');
  for (const i of [1, 2, 3]) ins.run(`p${i}`, 't1', `hello ${i}`, `hello ${i}`);
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts_fts'), 3);
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts_fts f JOIN posts p ON p.seq = f.rowid AND p.id = f.post_id'), 3);
  db.prepare("UPDATE posts SET message_lower = 'zebra crossing' WHERE id = 'p2'").run();
  assert.equal(count(db, "SELECT count(*) AS n FROM posts_fts WHERE posts_fts MATCH 'zebra'"), 1);
  assert.equal(count(db, "SELECT count(*) AS n FROM posts_fts WHERE posts_fts MATCH 'hello'"), 2);
  db.prepare("UPDATE posts SET message = 'same' WHERE id = 'p1'").run(); // текст FTS не менялся: строка одна
  db.prepare("DELETE FROM posts WHERE id = 'p3'").run();
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts_fts'), 2);
  assert.deepEqual(ftsStatus(db).fts_sync_ok, true);
});

test('FTS v4: миграция схлопывает 1000 дублей до 1:1 inline и идемпотентна', (t) => {
  const dir = tmp(); const db = legacyFtsDb(dir, 1200);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts_fts'), 2200);
  migrate(db);
  const st = db.prepare('SELECT * FROM fts_repair_state WHERE id = 1').get();
  assert.equal(st.phase, 'done'); assert.equal(Number(st.rows_after), 1200); assert.equal(Number(st.rows_before), 2200);
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts_fts'), 1200);
  assert.equal(count(db, "SELECT count(*) AS n FROM posts_fts WHERE posts_fts MATCH 'msg'"), 1200);
  db.prepare("INSERT INTO posts(id,thread_id,message,message_lower) VALUES('late','t1','late one','late one')").run();
  migrate(db); migrate(db);
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts_fts'), 1201);
});

test('FTS v4: большая БД — pending + shadow, чанковый repairFts и посты во время repair не теряются', async (t) => {
  const dir = tmp(); const db = legacyFtsDb(dir, INLINE_REBUILD_MAX + 1);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  applySchemaV4(db);
  assert.equal(db.prepare('SELECT phase FROM fts_repair_state').get().phase, 'pending');
  assert.equal(ftsStatus(db).fts_sync_ok, false);
  db.prepare("INSERT INTO posts(id,thread_id,message,message_lower) VALUES('during','t1','during repair','during repair')").run();
  const res = await repairFts(db, { chunk: 1500, pauseMs: 0, shrink: { skip: true } });
  assert.equal(res.phase, 'done');
  const total = count(db, 'SELECT count(*) AS n FROM posts');
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts_fts'), total);
  assert.equal(count(db, "SELECT count(*) AS n FROM posts_fts WHERE posts_fts MATCH 'during'"), 1);
  assert.equal(ftsStatus(db).fts_sync_ok, true);
});

test('миграция курсоров: degraded → retryable backfill с сохранением next_before/newest/oldest', (t) => {
  const dir = tmp(); const { db } = openDatabase({ dataDir: dir });
  const first = createIndexerService({ db });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const cur = db.prepare(`INSERT INTO index_channel_cursor(channel_id,phase,next_before,newest_create_at,oldest_create_at,last_error_code)
    VALUES(?,?,?,?,?,?)`);
  cur.run('chanrep', 'degraded', 'xxx', 900, 100, 'REPEATED_PAGE_HASH');
  cur.run('chanapi', 'degraded', 'keepme', 800, 200, 'MM_API_ERROR');
  cur.run('chan23', 'degraded', 'k23', 700, 300, '23');
  cur.run('chanforb', 'degraded', 'zzz', 600, 400, 'MM_FORBIDDEN');
  const ins = db.prepare('INSERT INTO posts(id,thread_id,channel_id,create_at,message,message_lower) VALUES(?,?,?,?,?,?)');
  ins.run('old1', 't', 'chanrep', 100, 'a', 'a'); ins.run('new1', 't', 'chanrep', 900, 'b', 'b');
  db.prepare("DELETE FROM meta WHERE key = 'indexer_v4_cursors'").run();
  createIndexerService({ db });
  const row = (id) => db.prepare('SELECT * FROM index_channel_cursor WHERE channel_id = ?').get(id);
  assert.equal(row('chanrep').phase, 'backfill'); assert.equal(row('chanrep').next_before, 'old1');
  assert.equal(row('chanapi').next_before, 'keepme'); assert.equal(row('chan23').phase, 'backfill');
  assert.equal(row('chanapi').newest_create_at, 800); assert.equal(row('chanapi').oldest_create_at, 200);
  assert.equal(row('chanrep').last_error_code, ''); assert.equal(row('chanrep').incremental_since, 900);
  assert.equal(row('chanforb').phase, 'degraded');
  return first.stop();
});

test('прогресс: done_channels = только complete, degraded отдельно, 100% только без ошибок', (t) => {
  const dir = tmp(); const { db } = openDatabase({ dataDir: dir });
  const svc = createIndexerService({ db });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  for (const id of ['c1', 'c2', 'c3']) db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES(?,'t','O',?)").run(id, id);
  const set = (id, phase) => db.prepare('INSERT INTO index_channel_cursor(channel_id,phase) VALUES(?,?) ON CONFLICT(channel_id) DO UPDATE SET phase=excluded.phase').run(id, phase);
  set('c1', 'complete'); set('c2', 'degraded'); set('c3', 'backfill');
  const p = buildIndexProgress(db, { extended: true, phase: 'backfill' });
  assert.deepEqual([p.done_channels, p.degraded_channels, p.backfill_channels, p.percent, p.mode], [1, 1, 1, 33, 'backfill']);
  set('c3', 'complete');
  const mid2 = buildIndexProgress(db, { extended: true, worker_alive: true, has_session: true });
  assert.equal(mid2.done_channels, 2); assert.equal(mid2.percent, 66); assert.equal(mid2.mode, 'incremental');
  set('c2', 'complete');
  assert.equal(buildIndexProgress(db, { extended: true }).percent, 100);
  assert.equal(buildIndexProgress(db, { extended: true }).mode, 'idle');
  return svc.stop();
});

// ---- mock MM + e2e с реальным Worker ----
function makeWorld({ a, b }) {
  const chans = [mid('cha', 1), mid('chb', 2)];
  const post = (ch, n, user) => ({ id: mid(`p${ch === chans[0] ? 'a' : 'b'}`, n), channel_id: ch, user_id: user, root_id: '', type: '',
    create_at: Date.now() - 1_000_000 + n * 100, update_at: Date.now() - 1_000_000 + n * 100, message: `Message ${n} ${ch.slice(0, 4)}`, props: {} });
  const list = (ch, n) => Array.from({ length: n }, (_, i) => post(ch, i + 1, mid('u', 1 + (i % 3)))).reverse();
  const w = { chans, posts: { [chans[0]]: list(chans[0], a), [chans[1]]: list(chans[1], b) }, failBefore: false,
    users: { [mid('u', 1)]: { id: mid('u', 1), username: 'u1' }, [mid('u', 2)]: { id: mid('u', 2), username: 'u2', is_bot: true } } };
  w.page = (ch, q) => {
    const l = w.posts[ch];
    let items = l;
    if (q.has('since')) items = l.filter((p) => p.update_at > Number(q.get('since')));
    else {
      if (q.has('before')) items = l.slice(l.findIndex((p) => p.id === q.get('before')) + 1);
      items = items.slice(0, Number(q.get('per_page') || 200));
    }
    return { order: items.map((p) => p.id), posts: Object.fromEntries(items.map((p) => [p.id, p])) };
  };
  w.handle = (method, u, body) => {
    const m = /^\/api\/v4\/channels\/([a-z0-9]{26})\/posts$/.exec(u.pathname);
    if (u.pathname === '/api/v4/users/me/teams') return [200, [{ id: TEAM }]];
    if (u.pathname === `/api/v4/users/me/teams/${TEAM}/channels`) return [200, chans.map((id, i) => ({ id, team_id: TEAM, type: 'O', name: `c${i}`, display_name: `C${i}` }))];
    if (method === 'POST' && u.pathname === '/api/v4/users/ids') return [200, JSON.parse(body).filter((i) => w.users[i]).map((i) => w.users[i])];
    if (m && w.failBefore && m[1] === chans[0] && u.searchParams.has('before')) return [500, {}];
    return m ? [200, w.page(m[1], u.searchParams)] : [404, {}];
  };
  return w;
}
async function setup(t, sizes) {
  const dir = tmp(); const { db } = openDatabase({ dataDir: dir });
  const world = makeWorld(sizes); const hits = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'); hits.push({ method: req.method, path: u.pathname, search: u.search, auth: req.headers.authorization });
      const [status, json] = world.handle(req.method, u, body);
      res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const service = createIndexerService({ db, dataDir: dir, resolveRun: async () => ({ mmUrl: url, token: 'tok' }), budgets: { pacingMs: 5, batchYieldMs: 1, idleSleepMs: 100 } });
  t.after(async () => { await service.stop(); server.closeAllConnections(); await new Promise((r) => server.close(r)); db.close(); rmSync(dir, { recursive: true, force: true }); });
  return { db, world, hits, service };
}
const phaseOf = (db, id) => db.prepare('SELECT * FROM index_channel_cursor WHERE channel_id = ?').get(id);

test('Worker e2e: discovery → backfill → complete → incremental since= → hydration, только read-only', async (t) => {
  const { db, world, hits, service } = await setup(t, { a: 250, b: 3 });
  const [A, B] = world.chans;
  service.start();
  await waitFor(() => service.getStatus().done_channels === 2);
  const s = service.getStatus();
  assert.equal(s.worker_alive, true); assert.equal(s.worker_mode, 'direct'); assert.equal(s.degraded_channels, 0);
  assert.equal(count(db, 'SELECT count(*) AS n FROM posts'), 253);
  assert.equal(ftsStatus(db).fts_sync_ok, true);
  await waitFor(() => count(db, 'SELECT count(*) AS n FROM users') === 2);
  assert.equal(count(db, `SELECT count(*) AS n FROM user_hydrate_miss WHERE user_id = '${mid('u', 3)}'`), 1);
  assert.ok(hits.some((h) => h.search.includes('before=')));
  assert.equal(phaseOf(db, A).last_error_code, '');
  // incremental: новый и отредактированный пост приходят по since=, REPEATED_PAGE_HASH нет
  const fresh = { ...world.posts[A][0], id: mid('pa', 999), create_at: Date.now(), update_at: Date.now(), message: 'brand new' };
  world.posts[A] = [fresh, world.posts[A][0], { ...world.posts[A][1], message: 'edited text', update_at: Date.now() }, ...world.posts[A].slice(2)];
  service.wake('manual');
  await waitFor(() => count(db, 'SELECT count(*) AS n FROM posts') === 254);
  await waitFor(() => db.prepare('SELECT message FROM posts WHERE id = ?').get(world.posts[A][2].id).message === 'edited text');
  await waitFor(() => db.prepare("SELECT 1 AS n FROM meta WHERE key = 'indexer_incremental_last_at'").get());
  // run-строка incremental пишется после завершения прохода по всем каналам, а не в момент появления постов
  await waitFor(() => db.prepare("SELECT 1 AS n FROM index_runs WHERE phase = 'incremental'").get());
  assert.ok(hits.some((h) => h.search.includes('since=')));
  assert.equal(phaseOf(db, B).phase, 'complete'); assert.equal(ftsStatus(db).fts_sync_ok, true);
  assert.deepEqual(db.prepare('SELECT DISTINCT phase FROM index_runs ORDER BY phase').all().map((r) => r.phase), ['backfill', 'incremental']);
  assert.ok(hits.every((h) => h.auth === 'Bearer tok' && (h.method === 'GET' || h.path === '/api/v4/users/ids')));
  await service.stop();
  assert.equal(service.supervisor.getState().worker_alive, false);
});

test('Worker: ошибка MM → degraded с backoff и сохранённым курсором; Run сбрасывает backoff и дозаливает', async (t) => {
  const { db, world, service } = await setup(t, { a: 250, b: 3 });
  const A = world.chans[0];
  world.failBefore = true;
  service.start();
  await waitFor(() => phaseOf(db, A)?.phase === 'degraded');
  const row = phaseOf(db, A);
  assert.equal(row.last_error_code, 'MM_API_ERROR'); assert.equal(row.next_before, world.posts[A][199].id);
  assert.equal(row.retry_count, 1); assert.ok(row.next_retry_at > Date.now());
  assert.equal(count(db, `SELECT count(*) AS n FROM posts WHERE channel_id = '${A}'`), 200);
  assert.equal(service.getStatus().degraded_channels, 1);
  world.failBefore = false;
  await service.runCycleNow();
  await waitFor(() => phaseOf(db, A).phase === 'complete');
  assert.equal(count(db, `SELECT count(*) AS n FROM posts WHERE channel_id = '${A}'`), 250);
  assert.equal(phaseOf(db, A).retry_count, 0); assert.equal(ftsStatus(db).fts_sync_ok, true);
});

// ---- supervisor: ровно один Worker, recycle без остановки ----
const STUB = `import {parentPort} from 'node:worker_threads';
parentPort.postMessage({type:'ready'});
parentPort.on('message', (m) => {
  if (m.type === 'shutdown') process.exit(0);
  if (m.type === 'wake' && m.reason === 'ws.reconnect') { parentPort.postMessage({type:'recycle'}); setTimeout(() => process.exit(0), 5); }
});`;
test('supervisor: не более одного Worker, recycle → рестарт без утечки, stop() чистый', async () => {
  const starts = [];
  const sup = createSupervisor({
    dbFile: '/tmp/x.sqlite', resolveSession: async () => ({ baseUrl: 'http://127.0.0.1:1', token: 't' }), restartMs: 30,
    workerUrl: new URL(`data:text/javascript,${encodeURIComponent(STUB)}`), graceMs: 1000,
    onChange: () => { if (sup.getState().lifecycle === 'starting') starts.push(Date.now()); },
  });
  await Promise.all([sup.start(), sup.start(), sup.start()]);
  sup.wake('manual'); sup.wake('mm.synced');
  await waitFor(() => sup.getState().lifecycle === 'running');
  assert.equal(starts.length, 1);
  sup.wake('ws.reconnect');
  await waitFor(() => starts.length === 2 && sup.getState().lifecycle === 'running');
  assert.equal(sup.getState().worker_restarts, 0);
  await sup.stop();
  assert.equal(sup.getState().worker_alive, false); assert.equal(sup.getState().lifecycle, 'stopped');
  assert.equal(starts.length, 2);
});

test('read-only: POST /api/v4/posts запрещён, users/ids разрешён; node:sqlite только в db.js; busy-retry', async () => {
  const baseUrl = 'https://mm.example.test';
  assert.throws(() => assertAllowed('POST', '/api/v4/posts', { baseUrl }), { code: 'MM_WRITE_FORBIDDEN' });
  assert.throws(() => assertAllowed('PUT', '/api/v4/users/me/status', { baseUrl }), { code: 'MM_WRITE_FORBIDDEN' });
  assert.equal(assertAllowed('POST', '/api/v4/users/ids', { baseUrl }).routeId, 'users_ids');
  assert.equal(assertAllowed('GET', `/api/v4/channels/${mid('c', 1)}/posts?since=5&per_page=200`, { baseUrl }).routeId, 'channel_posts');
  let seen = null;
  const client = createMmClient({ baseUrl, token: 'tok', fetchImpl: async (url, init) => { seen = { url, init }; return Response.json([]); } });
  await client.postUsersByIds(['bad id', mid('u', 1)]);
  assert.deepEqual(JSON.parse(seen.init.body), [mid('u', 1)]);
  const src = path.join(import.meta.dirname, '../src');
  const withSqlite = readdirSync(src).filter((f) => f.endsWith('.js') && /from 'node:sqlite'/.test(readFileSync(path.join(src, f), 'utf8')));
  assert.deepEqual(withSqlite, ['db.js']);
  assert.equal(/node:sqlite|DatabaseSync/.test(readFileSync(path.join(src, 'indexer-worker.js'), 'utf8')), false);
  let tries = 0;
  assert.equal(withBusyRetry(() => { tries += 1; if (tries < 3) throw new Error('database is locked'); return 'ok'; }, { sleep: () => {} }), 'ok');
  assert.throws(() => withBusyRetry(() => { throw new Error('SQLITE_BUSY'); }, { attempts: 2, sleep: () => {} }), /SQLITE_BUSY/);
});
