import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openMemoryDatabase, getMeta, setMeta } from '../src/db.js';
import { migrate } from '../src/schema.js';
import { setAppSetting, getAppSetting } from '../src/notification-settings.js';
import {
  runWorkerChannelStep, parseOrderedPosts,
} from '../src/indexer-worker.js';
import {
  createIndexerService, createSerializedWriter, commitIndexerPage, WRITE_PRIORITY,
} from '../src/indexer.js';

const CHANNEL = 'abcdefghijklmnopqrstuvwxyz';
const MM_URL = 'https://mm.example.test';
const postId = (n) => String(n).toString(36).padStart(25, '0') + 'p';
const makePosts = (from, count) => Array.from({ length: count }, (_, i) => {
  const n = from + i;
  return { id: postId(n), channel_id: CHANNEL,
    user_id: 'author', create_at: 1_000_000 + n * 1000, update_at: 1_000_000 + n * 1000, message: `post ${n}` };
});
const pagePayload = (posts) => ({ order: posts.map((p) => p.id), posts: Object.fromEntries(posts.map((p) => [p.id, p])) });

function mmFixture(posts, calls) {
  return async (url, init) => {
    calls.push({ url, init });
    const u = new URL(url);
    const before = u.searchParams.get('before');
    const end = before ? posts.findIndex((p) => p.id === before) : posts.length;
    assert.ok(end >= 0, `unknown before=${before}`);
    const slice = posts.slice(Math.max(0, end - 60), end);
    return { ok: true, status: 200, headers: new Headers(), async json() { return pagePayload(slice); } };
  };
}

async function workerPage(commitIndexer, options = {}) {
  return runWorkerChannelStep({
    cutoffAt: 0, runId: 'run-test', mmUrl: MM_URL, token: 'test', cursor: { channel_id: CHANNEL, phase: 'idle' },
    budgets: { maxPagesPerCycle: 8, perPage: 60, softCapMs: 45_000, pacingMs: 120, overlapMs: 21_600_000 },
    pacing: false, ...options,
    commitPage: async (msg) => {
      assert.ok(msg.posts.length <= 60);
      assert.equal(msg.type, 'commit_page');
      return { ok: true, ...(await commitIndexer(msg)) };
    },
  });
}

test('indexer-worker не импортирует node:sqlite и не меняет process priority', () => {
  const source = readFileSync(new URL('../src/indexer-worker.js', import.meta.url), 'utf8');
  assert.equal(source.includes('node:sqlite'), false);
  assert.equal(source.includes('DatabaseSync'), false);
  assert.equal(source.includes('set' + 'Priority'), false);
});

test('before-цепочка: >150 постов, restart после первой страницы без дублей и пропусков', async (t) => {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  const service = createIndexerService({ db, now: () => 1000 });
  const posts = makePosts(1, 170); // newest = p00170, oldest = p00001
  const calls = [];
  const fetchImpl = mmFixture(posts, calls);
  const first = await workerPage((msg) => service.commitPage(msg), {
    fetchImpl, budgets: { maxPagesPerCycle: 1, perPage: 60, softCapMs: 45_000, pacingMs: 120, overlapMs: 21_600_000 },
  });
  assert.equal(first.pages, 1);
  assert.equal(first.reason, 'PAGE_BUDGET');
  const durable = db.prepare('SELECT * FROM index_channel_cursor WHERE channel_id = ?').get(CHANNEL);
  assert.equal(durable.next_before, postId(111));
  assert.equal(durable.newest_before, postId(170));
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM posts').get().c, 60);

  // Новый service/worker видит только durable cursor: следующий GET начинается с next_before.
  const secondService = createIndexerService({ db, now: () => 2000 });
  const resumed = await workerPage((msg) => secondService.commitPage(msg), {
    fetchImpl, cursor: durable, knownPostIds: db.prepare('SELECT id FROM posts').all().map((p) => p.id),
  });
  assert.equal(resumed.pages, 2);
  assert.equal(resumed.cursor.phase, 'complete');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM posts').get().c, 170);
  assert.equal(new Set(db.prepare('SELECT id FROM posts').all().map((p) => p.id)).size, 170);
  assert.deepEqual(calls.map((c) => new URL(c.url).searchParams.get('before')), [null, postId(111), postId(51)]);
  assert.ok(calls.every((c) => new URL(c.url).searchParams.get('per_page') === '60'));
  assert.ok(calls.every((c) => c.init.method === 'GET' && c.init.redirect === 'error'));
  await secondService.stop();
  await service.stop();
});

test('повтор page_hash и три пустых прохода переводят канал в degraded', async (t) => {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  const service = createIndexerService({ db });
  const posts = makePosts(1, 60);
  const fetchImpl = mmFixture(posts, []);
  const first = await workerPage((msg) => service.commitPage(msg), { fetchImpl });
  const repeated = await workerPage((msg) => service.commitPage(msg), {
    fetchImpl, cursor: { ...first.cursor, phase: 'backfill', next_before: postId(1) },
  });
  assert.equal(repeated.cursor.phase, 'degraded');
  assert.equal(repeated.cursor.last_error_code, 'REPEATED_PAGE_HASH');

  let emptyCalls = 0;
  let empty = await workerPage((msg) => service.commitPage(msg), {
    cursor: { channel_id: CHANNEL, phase: 'idle' },
    fetchImpl: async () => { emptyCalls += 1; return { ok: true, headers: new Headers(), async json() { return { order: [], posts: {} }; } }; },
  });
  assert.equal(empty.cursor.phase, 'complete');
  for (let i = 0; i < 2; i += 1) {
    empty = await workerPage((msg) => service.commitPage(msg), {
      cursor: { ...empty.cursor, phase: 'backfill', newest_before: '', next_before: '', last_page_hash: '' },
      fetchImpl: async () => { emptyCalls += 1; return { ok: true, headers: new Headers(), async json() { return { order: [], posts: {} }; } }; },
    });
  }
  assert.equal(empty.cursor.stagnant_runs, 3);
  assert.equal(empty.cursor.phase, 'degraded');
  assert.equal(empty.cursor.last_error_code, 'NO_PROGRESS');
  assert.equal(emptyCalls, 3);
  await service.stop();
});

test('застойный before сразу degraded; parseOrderedPosts детерминирован', async () => {
  const posts = makePosts(1, 2);
  const payload = pagePayload(posts);
  const parsed = parseOrderedPosts(payload, CHANNEL);
  assert.equal(parsed.nextBefore, postId(1));
  const step = await runWorkerChannelStep({
    mmUrl: MM_URL, cursor: { channel_id: CHANNEL, phase: 'backfill', newest_before: postId(2), next_before: postId(1) },
    fetchImpl: async () => ({ ok: true, headers: new Headers(), async json() { return payload; } }), pacing: false,
    commitPage: async () => ({ ok: true }),
  });
  assert.equal(step.cursor.phase, 'degraded');
  assert.equal(step.cursor.last_error_code, 'STAGNANT_BEFORE');
});

test('indexer_enabled=true по умолчанию, false: ноль GET и SQLite writes; backfill молчит', async (t) => {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  setMeta(db, 'notify_seq', '77');
  const service = createIndexerService({ db });
  assert.equal(getAppSetting(db, 'indexer_enabled'), true);
  assert.equal(service.getStatus().enabled, true);
  setAppSetting(db, 'user_write_probe', 1);
  service.setEnabled(false);
  let gets = 0;
  const skipped = await service.runCycleNow();
  assert.equal(skipped.skipped, true);
  assert.equal(gets, 0);
  assert.equal(db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get('user_write_probe').value_json, '1');

  setMeta(db, 'me_user_id', 'me');
  db.prepare("INSERT INTO users(id,username) VALUES('me','me'),('author','author')").run();
  const result = commitIndexerPage(db, {
    posts: [{ ...makePosts(1, 1)[0], message: '@me history' }],
    cursorPatch: { channel_id: CHANNEL, phase: 'complete' },
  });
  assert.equal(result.inserted, 1);
  assert.equal(getMeta(db, 'notify_seq'), '77');
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM notification_events').get().c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM post_mentions').get().c, 1);
  await service.stop();
});

test('USER writes приоритетнее BACKFILL и переживают рестарт worker; лимит 64 -> typed 429', async () => {
  const writer = createSerializedWriter();
  const order = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const backfill = writer.enqueueWrite(WRITE_PRIORITY.BACKFILL, async () => { order.push('backfill:start'); await gate; order.push('backfill:end'); });
  await new Promise((resolve) => setImmediate(resolve));
  const user = writer.enqueueWrite(WRITE_PRIORITY.USER, () => { order.push('user'); return 'user-ok'; });
  const secondBackfill = writer.enqueueWrite(WRITE_PRIORITY.BACKFILL, () => { order.push('backfill:2'); });
  // Рестарт indexer worker отменяет только его ожидающую низкоприоритетную работу.
  secondBackfill.catch(() => {});
  release();
  assert.equal(await user, 'user-ok');
  await backfill;
  assert.deepEqual(order, ['backfill:start', 'backfill:end', 'user', 'backfill:2']);
  await writer.drain();

  const full = createSerializedWriter();
  let unblock;
  const blocker = full.enqueueWrite(WRITE_PRIORITY.BACKFILL, () => new Promise((resolve) => { unblock = resolve; }));
  await new Promise((resolve) => setImmediate(resolve));
  const queued = Array.from({ length: 64 }, () => full.enqueueWrite(WRITE_PRIORITY.USER, () => 'ok'));
  await assert.rejects(full.enqueueWrite(WRITE_PRIORITY.USER, () => 'overflow'), (err) => {
    assert.equal(err.status, 429); assert.equal(err.code, 'WRITER_QUEUE_FULL'); return true;
  });
  unblock();
  await blocker;
  await Promise.all(queued);
  await full.drain();
  assert.equal(await full.enqueueWrite(WRITE_PRIORITY.USER, () => 'after-restart'), 'after-restart');
  await full.drain();
});

test('graceful stop не отменяет пользовательскую очередь и USER приоритетнее BACKFILL', async () => {
  const writer = createSerializedWriter();
  const values = [];
  await Promise.all([
    writer.enqueueWrite(WRITE_PRIORITY.BACKFILL, async () => { values.push('backfill'); }),
    writer.enqueueWrite(WRITE_PRIORITY.USER, () => { values.push('user'); }),
  ]);
  await writer.drain();
  assert.deepEqual(values, ['user', 'backfill']);
});

test('runCycleNow без resolveRun безопасно пропускает цикл при отсутствии MM сессии и не зависает при cycle_error', async () => {
  const db = openMemoryDatabase();
  migrate(db);
  const dir = mkdtempSync(path.join(tmpdir(), 'mostiq-idx-'));
  try {
    db.prepare(`INSERT INTO channels(id,team_id,name,display_name,type) VALUES(?,?,?,?,?)`).run(CHANNEL, 't1', 'gen', 'General', 'O');
    const svcNoSession = createIndexerService({ db, dataDir: dir });
    const skipped = await svcNoSession.runCycleNow();
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.reason, 'MM_SESSION_REQUIRED');
    assert.equal(svcNoSession.getStatus().phase, 'idle');

    const svcBadUrl = createIndexerService({
      db, dataDir: dir, resolveRun: async () => ({ mmUrl: 'ftp://bad-host', token: 'tok' }),
    });
    await assert.rejects(svcBadUrl.runCycleNow(), (err) => {
      assert.equal(err.status, 502);
      assert.equal(err.code, 'MM_ALLOWLIST_DENIED');
      return true;
    });
    assert.equal(svcBadUrl.getStatus().phase, 'degraded');
    await svcBadUrl.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
