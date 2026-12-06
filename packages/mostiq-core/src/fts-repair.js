// REQ-04 (UX-v18): идемпотентная пересборка posts_fts в чистые 1:1 (rowid = posts.seq), swap и усадка файла.
// Модуль не импортирует node:sqlite: handle БД передаётся снаружи. DML индексатор-таблиц здесь отсутствует.
import { statfsSync } from 'node:fs';
import path from 'node:path';

export const COPY_CHUNK = 2000;
export const COPY_PAUSE_MS = 25;
export const MAX_SWAP_ATTEMPTS = 3;
const MIB = 1024 * 1024;
const TRIGGERS = ['posts_fts_ai', 'posts_fts_au', 'posts_fts_ad'];
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

// Первое поле строки: `AS n` для SELECT и имя прагмы (freelist_count, page_size) для PRAGMA.
export const scalar = (db, sql, ...params) => {
  const row = db.prepare(sql).get(...params);
  return Number(row ? (row.n ?? Object.values(row)[0]) : 0) || 0;
};
export const tableExists = (db, name) => Boolean(db.prepare(
  "SELECT 1 AS n FROM sqlite_master WHERE name = ? AND type IN ('table','view')").get(name));

export function createShadowFts(db, name = 'posts_fts_v4') {
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS ${name} USING fts5(
    post_id UNINDEXED, thread_id UNINDEXED, message_lower, tokenize='trigram')`);
}

// Три триггера дают O(log N) на запись: DELETE/INSERT по rowid = posts.seq. В posts идентификатор поста — колонка id.
export function createFtsTriggers(db, t) {
  for (const n of TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${n}`);
  db.exec(`CREATE TRIGGER posts_fts_ai AFTER INSERT ON posts BEGIN
    DELETE FROM ${t} WHERE rowid = new.seq;
    INSERT INTO ${t}(rowid, post_id, thread_id, message_lower) VALUES (new.seq, new.id, new.thread_id, new.message_lower);
  END`);
  db.exec(`CREATE TRIGGER posts_fts_au AFTER UPDATE OF id, thread_id, message_lower ON posts
    WHEN old.message_lower IS NOT new.message_lower OR old.thread_id IS NOT new.thread_id OR old.id IS NOT new.id
  BEGIN
    DELETE FROM ${t} WHERE rowid = old.seq;
    INSERT INTO ${t}(rowid, post_id, thread_id, message_lower) VALUES (new.seq, new.id, new.thread_id, new.message_lower);
  END`);
  db.exec(`CREATE TRIGGER posts_fts_ad AFTER DELETE ON posts BEGIN
    DELETE FROM ${t} WHERE rowid = old.seq;
  END`);
}

export function triggersTarget(db, t) {
  const rows = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'posts_fts_a%'").all();
  const re = new RegExp(`\\b${t}\\b`);
  return TRIGGERS.every((n) => rows.some((r) => r.name === n && re.test(String(r.sql))));
}

export function ftsRowCount(db, table = 'posts_fts') {
  if (!tableExists(db, table)) return 0;
  try { return scalar(db, `SELECT count(*) AS n FROM ${table}_docsize`); } catch { return scalar(db, `SELECT count(*) AS n FROM ${table}`); }
}

export const readRepairState = (db) => (tableExists(db, 'fts_repair_state')
  ? db.prepare('SELECT * FROM fts_repair_state WHERE id = 1').get() || null : null);

// Идемпотентное копирование чанка: NOT EXISTS защищает от дублей со строками, уже вставленными триггером.
export function copyChunk(db, fts, fromSeq, limit, { manageTx = true } = {}) {
  const hi = db.prepare('SELECT max(seq) AS m FROM (SELECT seq FROM posts WHERE seq > ? ORDER BY seq LIMIT ?)')
    .get(fromSeq, limit)?.m;
  if (hi == null) return { done: true, lastSeq: fromSeq, copied: 0 };
  if (manageTx) db.exec('BEGIN IMMEDIATE');
  try {
    const r = db.prepare(`INSERT INTO ${fts}(rowid, post_id, thread_id, message_lower)
      SELECT p.seq, p.id, p.thread_id, p.message_lower FROM posts p
      WHERE p.seq > ? AND p.seq <= ? AND NOT EXISTS (SELECT 1 FROM ${fts} f WHERE f.rowid = p.seq)`).run(fromSeq, hi);
    db.prepare("UPDATE fts_repair_state SET phase='copying', last_seq=?, copied=copied+?, updated_at=? WHERE id=1")
      .run(Number(hi), Number(r.changes), Date.now());
    if (manageTx) db.exec('COMMIT');
    return { done: false, lastSeq: Number(hi), copied: Number(r.changes) };
  } catch (e) {
    if (manageTx) db.exec('ROLLBACK');
    throw e;
  }
}

// Одна короткая транзакция: сироты → сверка счётчиков → DROP старой → RENAME → триггеры на итоговое имя.
export function finalizeSwap(db, { manageTx = true } = {}) {
  if (manageTx) db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DELETE FROM posts_fts_v4 WHERE rowid NOT IN (SELECT seq FROM posts)');
    const p = scalar(db, 'SELECT count(*) AS n FROM posts');
    const f = scalar(db, 'SELECT count(*) AS n FROM posts_fts_v4');
    if (p !== f) throw Object.assign(new Error('FTS_V4_COUNT_MISMATCH'), { posts: p, fts: f });
    for (const n of TRIGGERS) db.exec(`DROP TRIGGER IF EXISTS ${n}`);
    if (tableExists(db, 'posts_fts')) db.exec('DROP TABLE posts_fts');
    db.exec('ALTER TABLE posts_fts_v4 RENAME TO posts_fts');
    createFtsTriggers(db, 'posts_fts');
    db.prepare("UPDATE fts_repair_state SET phase='done', rows_after=?, finished_at=?, updated_at=? WHERE id=1")
      .run(p, Date.now(), Date.now());
    if (manageTx) db.exec('COMMIT');
    return { posts: p, fts: f };
  } catch (e) {
    if (manageTx) db.exec('ROLLBACK');
    throw e;
  }
}

// Усадка: checkpoint → (если много free-pages и есть место) auto_vacuum=INCREMENTAL + VACUUM → checkpoint.
export function shrinkDatabase(db, { dir = '', thresholdBytes = 200 * MIB, minFreeBytes = 400 * MIB, skip = false } = {}) {
  const res = { vacuumed: false, reason: '' };
  const st = readRepairState(db);
  if (skip || process.env.MOSTIQ_SKIP_VACUUM === '1') return { ...res, reason: 'skipped' };
  if (!st || st.vacuumed_at) return { ...res, reason: 'already' };
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const freeBytes = scalar(db, 'PRAGMA freelist_count') * scalar(db, 'PRAGMA page_size');
  let enough = true;
  try { if (dir) { const s = statfsSync(path.resolve(dir)); enough = Number(s.bavail) * Number(s.bsize) >= minFreeBytes; } } catch { enough = false; }
  if (freeBytes > thresholdBytes && enough) {
    db.exec('PRAGMA auto_vacuum = INCREMENTAL');
    db.exec('VACUUM');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    res.vacuumed = true;
  } else res.reason = enough ? 'small' : 'no_space';
  db.prepare('UPDATE fts_repair_state SET vacuumed_at=?, updated_at=? WHERE id=1').run(Date.now(), Date.now());
  return res;
}

// Полный проход (Worker): copy чанками с паузой → swap (до 3 попыток с догоном с last_seq=0) → усадка.
export async function repairFts(db, { chunk = COPY_CHUNK, pauseMs = COPY_PAUSE_MS, sleep = sleepMs, shouldStop = null, onProgress = null, dir = '', shrink = {} } = {}) {
  let st = readRepairState(db);
  if (!st) return { phase: 'absent' };
  if (st.phase !== 'done') {
    createShadowFts(db);
    createFtsTriggers(db, 'posts_fts_v4');
    let from = Number(st.last_seq) || 0;
    for (let attempt = 1; ; attempt += 1) {
      for (;;) {
        const r = copyChunk(db, 'posts_fts_v4', from, chunk);
        if (r.done) break;
        from = r.lastSeq;
        onProgress?.({ copied: from });
        if (shouldStop?.()) return { phase: 'interrupted' };
        await sleep(pauseMs);
      }
      try { finalizeSwap(db); break; } catch (e) {
        if (e.message !== 'FTS_V4_COUNT_MISMATCH') throw e;
        if (attempt >= MAX_SWAP_ATTEMPTS) return { phase: 'failed', error: 'FTS_REPAIR_FAILED', detail: { posts: e.posts, fts: e.fts } };
        from = 0;
      }
    }
  }
  const shrunk = shrinkDatabase(db, { dir, ...shrink });
  return { phase: 'done', ...shrunk };
}

// Состояние для статуса: fts_rows == posts_count; fts_repair описывает идущую пересборку.
export function ftsStatus(db) {
  const posts = tableExists(db, 'posts') ? scalar(db, 'SELECT count(*) AS n FROM posts') : 0;
  const rows = ftsRowCount(db);
  const st = readRepairState(db);
  const repairing = Boolean(st && st.phase !== 'done');
  return {
    posts_count: posts, fts_rows: rows, fts_sync_ok: !repairing && rows === posts,
    fts_repair: repairing ? { phase: st.phase, copied: Number(st.copied) || 0, total: posts } : null,
  };
}
