// W3-B: backfill last_post_at (AD-003), tab=threads без scanLimit (AD-007),
// RO users без усечения 2000 + resolve c омонимами (AD-005). MM — только GET через fetch-двойник.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase, openReadOnlySnapshot } from '../src/db.js';
import { migrateV1ToV2, backfillThreadLastPostAt } from '../src/migrations.js';
import { backfillThreadFromMm, collectIncompleteThreadIds } from '../src/mm-thread-backfill.js';
import { buildInbox } from '../src/inbox.js';
import { createHandlers } from '../src/api.js';
import { listUsersDirectory, resolveUsersByMention } from '../src/users-directory.js';
import { testDb, T0 } from './helpers.js';

const MM_URL = 'https://mm.sberdevices.ru';
const NOW = T0 + 5_000_000;
const pad2 = (n) => String(n).padStart(2, '0');
const ids = (res) => res.items.map((i) => i.thread_id);
const page = (db, opts) => buildInbox(db, { now: NOW, tab: 'threads', includeHidden: true, includeDone: true, ...opts });
const handlersFor = (db, extra = {}) => createHandlers({ db, env: {}, now: () => NOW, emit: () => {}, ...extra });
const getInbox = (h, qs = '') => h.inbox({ query: new URLSearchParams(`tab=threads&${qs}`) });
const totalChanges = (db) => db.prepare('SELECT total_changes() AS n').get().n;
const lastAt = (db, id) => db.prepare('SELECT last_post_at FROM threads WHERE id=?').get(id).last_post_at;
const threadRows = (db) => db.prepare('SELECT id, last_post_at FROM threads ORDER BY id').all();

// GET-only fetch-двойник MM: не-GET роняет тест; курсор страниц — через next_post_id.
function mmRecorder(pagesByRoot) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ url: String(url), method });
    assert.ok(method === 'GET' || method === 'HEAD', `MM строго read-only, получен ${method}`);
    const u = new URL(String(url));
    const rootId = decodeURIComponent(u.pathname.match(/posts\/([^/]+)\/thread/)?.[1] || '');
    const from = u.searchParams.get('fromPost') || '';
    const pages = pagesByRoot[rootId] || [];
    const idx = from ? pages.findIndex((p) => p.some((post) => post.id === from)) + 1 : 0;
    const posts = idx > 0 && idx < pages.length ? pages[idx] : (from ? [] : pages[0] || []);
    const next = idx >= 0 && idx + 1 < pages.length && posts.length ? posts[posts.length - 1].id : '';
    return { ok: true, status: 200, async json() { return { posts, next_post_id: next }; } };
  };
  return { calls, fetchImpl };
}

function mmPosts(rootId, count, { startAt = T0 + 1_000_000, stepMs = 1000, prefix = '' } = {}) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${rootId}-p${i}`, root_id: rootId, channel_id: 'c1', user_id: 'u1',
    message: `пост ${i}`, create_at: startAt + i * stepMs,
  }));
}

function seedThread(db, { id, lastPostAt, posts = [], replyCount = 0 }) {
  db.prepare("INSERT OR IGNORE INTO channels(id,type,name,display_name) VALUES('c1','O','c1','Канал')").run();
  db.prepare('INSERT INTO threads(id,channel_id,root_post_id,last_post_at,reply_count) VALUES(?,?,?,?,?)')
    .run(id, 'c1', id, lastPostAt, replyCount);
  const ins = db.prepare('INSERT INTO posts(id,thread_id,channel_id,user_id,create_at,message,message_lower) VALUES(?,?,?,?,?,?,?)');
  for (const p of posts) ins.run(p.id, id, 'c1', 'u1', p.createAt, p.msg, p.msg.toLowerCase());
}

function seedDirectoryUsers(db, count) {
  const ins = db.prepare('INSERT INTO users(id,username,first_name,last_name,display_name,updated_at) VALUES(?,?,?,?,?,?)');
  for (let i = 0; i < count; i++) ins.run(`u${pad2(i)}`, `user.${pad2(i)}`, 'Имя', `Фамилия${i}`, `Имя Фамилия${i}`, T0 + i);
}

function seedThreadsTab(db, count) {
  db.prepare("INSERT INTO channels(id,type,name,display_name) VALUES('c1','O','dev','Разработка')").run();
  const ins = db.prepare('INSERT INTO threads(id,channel_id,root_post_id,reply_count,last_post_at) VALUES(?,?,?,?,?)');
  for (let i = 1; i <= count; i++) ins.run(`t${pad2(i)}`, 'c1', `r${i}`, 1, T0 + i * 10_000);
}

function seedThreadsApi(db) {
  seedThreadsTab(db, 30);
  db.prepare("INSERT INTO mute_rules(id,scope,thread_id,reason,created_at,active) VALUES('mr1','thread','t30','шум',?,1)").run(T0);
  db.prepare("INSERT INTO triage_state(thread_id,status,snooze_until,pinned,updated_at) VALUES('t29','done',0,0,?)").run(T0);
  db.prepare("INSERT INTO triage_state(thread_id,status,snooze_until,pinned,updated_at) VALUES('t28','snoozed',?,0,?)").run(NOW + 3_600_000, T0);
}

// passport.ensureColumns добавляет owner/next_step лениво: на RO-снапшоте греем схему на writable-хендле.
function warmPassportColumns(db) {
  for (const [name, ddl] of [['owner', "TEXT NOT NULL DEFAULT ''"], ['next_step', "TEXT NOT NULL DEFAULT ''"]]) {
    const has = db.prepare('SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?').get('thread_passports', name);
    if (!has) db.exec(`ALTER TABLE thread_passports ADD COLUMN ${name} ${ddl}`);
  }
}

test('миграция backfillThreadLastPostAt: монотонный пересчёт, channel_stats, идемпотентность', () => {
  const db = openMemoryDatabase();
  db.exec('DELETE FROM channel_stats');
  seedThread(db, { id: 't1', lastPostAt: T0, posts: [
    { id: 'a1', createAt: T0 + 50_000, msg: 'корень' }, { id: 'a2', createAt: T0 + 90_000, msg: 'свежий ответ' },
  ] });
  seedThread(db, { id: 't2', lastPostAt: T0 + 500_000, posts: [{ id: 'b1', createAt: T0 + 10_000, msg: 'старый пост' }] });
  seedThread(db, { id: 't3', lastPostAt: T0 + 7_000 });
  assert.equal(migrateV1ToV2(db), true);
  assert.deepEqual([lastAt(db, 't1'), lastAt(db, 't2'), lastAt(db, 't3')], [T0 + 90_000, T0 + 500_000, T0 + 7_000]);
  assert.equal(db.prepare("SELECT last_post_at FROM channel_stats WHERE channel_id='c1'").get().last_post_at, T0 + 500_000);
  const before = threadRows(db);
  backfillThreadLastPostAt(db);
  migrateV1ToV2(db);
  assert.deepEqual(threadRows(db), before);
  db.close();
});

test('миграция на query_only-БД пропускается: 0 записей, устаревший last_post_at не меняется', () => {
  const db = openMemoryDatabase();
  seedThread(db, { id: 't1', lastPostAt: T0, posts: [{ id: 'a1', createAt: T0 + 90_000, msg: 'ответ' }] });
  db.exec('PRAGMA query_only = ON');
  const before = totalChanges(db);
  assert.equal(migrateV1ToV2(db), false);
  assert.equal(totalChanges(db), before);
  assert.equal(lastAt(db, 't1'), T0);
  db.close();
});

test('backfillThreadFromMm: GET-only к корпоративному MM и last_post_at = MAX(posts.create_at)', async () => {
  const db = openMemoryDatabase();
  seedThread(db, { id: 'root1', lastPostAt: T0, posts: [{ id: 'root1', createAt: T0, msg: 'корень' }] });
  const rec = mmRecorder({ root1: [mmPosts('root1', 3)] });
  const res = await backfillThreadFromMm(db, 'root1', { mmUrl: MM_URL, token: 'test-only', fetchImpl: rec.fetchImpl });
  assert.deepEqual([res.ok, res.inserted, rec.calls.length], [true, 3, 1]);
  assert.equal(lastAt(db, 'root1'), T0 + 1_002_000);
  assert.match(rec.calls[0].url, /^https:\/\/mm\.sberdevices\.ru\/api\/v4\/posts\/root1\/thread\?perPage=60$/);
  assert.deepEqual(await backfillThreadFromMm(db, 'root1', {}), { ok: false, inserted: 0, reason: 'missing_session' });
  db.close();
});

test('backfillThreadFromMm: пагинация <= maxPages=10 / maxPosts=600 и монотонный last_post_at', async () => {
  const db = openMemoryDatabase();
  seedThread(db, { id: 'root2', lastPostAt: T0 });
  const pages = Array.from({ length: 12 }, (_, p) => mmPosts('root2', 60, { startAt: T0 + p * 100_000, prefix: `pg${p}-` }));
  const rec = mmRecorder({ root2: pages });
  const res = await backfillThreadFromMm(db, 'root2', { mmUrl: MM_URL, token: 'test-only', fetchImpl: rec.fetchImpl });
  assert.deepEqual([res.ok, res.pages, res.total_fetched, res.inserted, rec.calls.length], [true, 10, 600, 600, 10]);
  assert.ok(rec.calls.every((c) => c.method === 'GET'));
  assert.equal(lastAt(db, 'root2'), T0 + 959_000);
  db.close();
});

test('backfillThreadFromMm: смена mm_session_epoch -> STALE_SESSION_EPOCH без финального пересчёта', async () => {
  const db = openMemoryDatabase();
  seedThread(db, { id: 'root3', lastPostAt: T0 });
  db.prepare("INSERT INTO meta(key,value) VALUES('mm_session_epoch','1')").run();
  const fetchImpl = async () => {
    db.prepare("UPDATE meta SET value='2' WHERE key='mm_session_epoch'").run();
    return { ok: true, status: 200, async json() { return { posts: mmPosts('root3', 2) }; } };
  };
  const res = await backfillThreadFromMm(db, 'root3', { mmUrl: MM_URL, token: 'test-only', fetchImpl });
  assert.deepEqual([res.ok, res.stale, res.reason], [false, true, 'STALE_SESSION_EPOCH']);
  assert.equal(lastAt(db, 'root3'), T0);
  db.close();
});

test('collectIncompleteThreadIds: только неполные треды, порядок last_post_at DESC', () => {
  const db = openMemoryDatabase();
  seedThread(db, { id: 'full', lastPostAt: T0 + 900, replyCount: 1, posts: [
    { id: 'full', createAt: T0, msg: 'корень' }, { id: 'full-r1', createAt: T0 + 10, msg: 'ответ' },
  ] });
  seedThread(db, { id: 'part', lastPostAt: T0 + 800, replyCount: 5, posts: [{ id: 'part', createAt: T0, msg: 'корень' }] });
  seedThread(db, { id: 'noroot', lastPostAt: T0 + 700 });
  assert.deepEqual(collectIncompleteThreadIds(db), ['part', 'noroot']);
  assert.deepEqual(collectIncompleteThreadIds(db, 1), ['part']);
  db.close();
});

test('tab=threads: прямой SQL last_post_at DESC, offset/total/has_more без потолка scanLimit=max*4', () => {
  const db = openMemoryDatabase();
  seedThreadsTab(db, 30);
  const res = page(db, { limit: 5 });
  assert.deepEqual([res.total, res.has_more, res.offset], [30, true, 0]);
  assert.deepEqual(ids(res), ['t30', 't29', 't28', 't27', 't26']);
  assert.ok(res.items.every((i) => i.last_post_at > 0));
  const mid = page(db, { limit: 7, offset: 7 });
  assert.deepEqual([mid.offset, mid.total, mid.items.length, mid.has_more], [7, 30, 7, true]);
  assert.deepEqual(ids(mid), ['t23', 't22', 't21', 't20', 't19', 't18', 't17']);
  const last = page(db, { limit: 500 });
  assert.deepEqual([last.items.length, last.has_more], [30, false]);
  db.close();
});

test('tab=threads: hidden/done/snoozed включены в DTO по умолчанию', () => {
  const db = openMemoryDatabase();
  seedThreadsApi(db);
  const res = page(db, { limit: 3 });
  assert.deepEqual(ids(res), ['t30', 't29', 't28']);
  assert.deepEqual([res.items[0].hidden, res.items[0].decision.hidden, res.include_hidden], [true, true, true]);
  assert.deepEqual([res.items[1].triage_status, res.items[2].triage_status], ['done', 'snoozed']);
  assert.ok(res.items[2].snooze_until > NOW);
  db.close();
});

test('tab=threads: include_hidden=false / include_done=false фильтруют через keyset без scanLimit', () => {
  const db = openMemoryDatabase();
  seedThreadsApi(db);
  const noHidden = buildInbox(db, { now: NOW, tab: 'threads', includeHidden: false, includeDone: true, limit: 500 });
  assert.deepEqual([noHidden.items.length, noHidden.has_more], [29, false]);
  assert.ok(!ids(noHidden).includes('t30'));
  const noDone = buildInbox(db, { now: NOW, tab: 'threads', includeHidden: true, includeDone: false, limit: 500 });
  assert.equal(noDone.items.length, 28);
  assert.ok(!ids(noDone).includes('t29') && !ids(noDone).includes('t28'));
  const both = buildInbox(db, { now: NOW, tab: 'threads', includeHidden: false, includeDone: false, limit: 2 });
  assert.deepEqual([ids(both), both.has_more], [['t27', 't26'], true]);
  db.close();
});

test('GET /api/v1/inbox?tab=threads: дефолты include_*=true, явные 0/false, пагинация offset/total/has_more', () => {
  const db = openMemoryDatabase();
  seedThreadsApi(db);
  const h = handlersFor(db);
  const def = getInbox(h, 'limit=3');
  assert.deepEqual([def.status, def.body.total, def.body.has_more, def.body.offset, def.body.include_hidden], [200, 30, true, 0, true]);
  assert.deepEqual(ids(def.body), ['t30', 't29', 't28']);
  assert.equal(getInbox(h, 'include_hidden=0&limit=500').body.items.length, 29);
  assert.equal(getInbox(h, 'include_done=false&limit=500').body.items.length, 28);
  const tail = getInbox(h, 'limit=7&offset=28');
  assert.deepEqual([tail.body.offset, ids(tail.body), tail.body.has_more], [28, ['t02', 't01'], false]);
  db.close();
});

test('GET /api/v1/users: справочник >2000 без усечения; limit только по явному параметру; dm_channel_id', () => {
  const db = openMemoryDatabase();
  seedDirectoryUsers(db, 2105);
  db.prepare("INSERT INTO channels(id,type,name,peer_user_id,updated_at) VALUES('dm-old','D','u00__me','u00',1)").run();
  db.prepare("INSERT INTO channels(id,type,name,peer_user_id,updated_at) VALUES('dm-new','D','u00__me','u00',2)").run();
  const full = listUsersDirectory(db);
  assert.deepEqual([full.total, full.users.length, full.users[0].id, new Set(full.users.map((u) => u.id)).size], [2105, 2105, 'u2104', 2105]);
  assert.deepEqual(full.users.filter((u) => ['u00', 'u01'].includes(u.id)).map((u) => u.dm_channel_id).sort(), ['dm-new', null].sort());
  assert.equal(listUsersDirectory(db, { limit: 3 }).users.length, 3);
  const h = handlersFor(db);
  const res = h.users({ query: new URLSearchParams() });
  assert.deepEqual([res.status, res.body.total, res.body.users.length], [200, 2105, 2105]);
  assert.equal(h.users({ query: new URLSearchParams('limit=5') }).body.users.length, 5);
  db.close();
});

test('GET /api/v1/users/resolve: Unicode case-fold, приоритет username и все омонимы display_name', () => {
  const db = openMemoryDatabase();
  const ins = db.prepare('INSERT INTO users(id,username,first_name,last_name,display_name,nickname,updated_at) VALUES(?,?,?,?,?,?,?)');
  ins.run('u_ap_b', 'andrey.pronin.b', 'Андрей', 'Пронин', 'Андрей Пронин', '', T0);
  ins.run('u_ap_a', 'andrey.pronin', 'Андрей', 'Пронин', 'Андрей Пронин', '', T0);
  ins.run('u_ap_c', 'pronin.a', 'Андрей', 'Пронин', 'Андрей Пронин', 'Проныря', T0);
  ins.run('u_nick', 'nick.only', '', '', '', 'Проныря', T0);
  assert.deepEqual(resolveUsersByMention(db, '@ANDREY.PRONIN').users.map((u) => u.id), ['u_ap_a']);
  const homonyms = resolveUsersByMention(db, '@АНДРЕЙ ПРОНИН');
  assert.deepEqual([homonyms.users.map((u) => u.id), homonyms.total], [['u_ap_a', 'u_ap_b', 'u_ap_c'], 3]);
  assert.deepEqual(resolveUsersByMention(db, 'андрей пронин').users.map((u) => u.id), ['u_ap_a', 'u_ap_b', 'u_ap_c']);
  assert.deepEqual(resolveUsersByMention(db, '@проныря').users.map((u) => u.id), ['u_nick', 'u_ap_c']);
  assert.deepEqual(resolveUsersByMention(db, '@нет-такого'), { users: [], total: 0 });
  assert.deepEqual(resolveUsersByMention(db, '  '), { users: [], total: 0 });
  assert.equal(resolveUsersByMention(db, '@андрей пронин', { limit: 2 }).users.length, 2);
  db.close();
});

test('GET /api/v1/users/resolve: HTTP-контракт q/limit и чистый RO (0 вызовов MM)', () => {
  const db = openMemoryDatabase();
  const ins = db.prepare('INSERT INTO users(id,username,display_name,updated_at) VALUES(?,?,?,?)');
  ins.run('h1', 'homer.one', 'Гомер Симпсон', T0);
  ins.run('h2', 'homer.two', 'Гомер Симпсон', T0);
  const rec = mmRecorder({});
  const h = handlersFor(db, { fetchImpl: rec.fetchImpl });
  const res = h.resolveUsers({ query: new URLSearchParams('q=ГОМЕР СИМПСОН') });
  assert.deepEqual([res.status, res.body.users.map((u) => u.id), res.body.total], [200, ['h1', 'h2'], 2]);
  assert.equal(h.resolveUsers({ query: new URLSearchParams('q=гомер симпсон&limit=1') }).body.users.length, 1);
  assert.deepEqual(h.resolveUsers({ query: new URLSearchParams() }).body, { users: [], total: 0 });
  assert.equal(rec.calls.length, 0);
  db.close();
});

test('RO-инвариант: users/resolve/tab=threads на readOnly-снапшоте без записей и без MM', (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  seedDirectoryUsers(ctx.db, 7);
  seedThreadsTab(ctx.db, 3);
  warmPassportColumns(ctx.db);
  buildInbox(ctx.db, { now: NOW, tab: 'threads', limit: 1 });
  ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const ro = openReadOnlySnapshot(ctx.file);
  t.after(() => ro.close());
  const rec = mmRecorder({});
  const h = handlersFor(ro, { fetchImpl: rec.fetchImpl });
  assert.equal(h.users({ query: new URLSearchParams() }).body.total, 7);
  assert.equal(h.resolveUsers({ query: new URLSearchParams('q=user.03') }).body.users[0].id, 'u03');
  const inbox = getInbox(h, 'limit=2');
  assert.deepEqual(ids(inbox.body), ['t03', 't02']);
  assert.equal(inbox.body.has_more, true);
  assert.equal(rec.calls.length, 0);
  assert.equal(totalChanges(ro), 0);
});
