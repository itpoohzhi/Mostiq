// Burst Coalescing: серии одного автора с шагом <= 120с (единый GROUP_WINDOW_MS для Core и UI).
import { withTransaction } from './db.js';
import { num, str, preview } from './util.js';

export const BURST_WINDOW_MS = 120_000;
export const GROUP_WINDOW_MS = BURST_WINDOW_MS;

export function groupSeries(rows, windowMs = BURST_WINDOW_MS) {
  const groups = [];
  let current = [];
  for (const row of rows) {
    const prev = current[current.length - 1];
    const same = prev && prev.user_id === row.user_id;
    const close = prev && num(row.create_at) - num(prev.create_at) <= windowMs;
    if (same && close) current.push(row);
    else {
      if (current.length) groups.push(current);
      current = [row];
    }
  }
  if (current.length) groups.push(current);
  return groups;
}

export function computeBursts(db, { windowMs = BURST_WINDOW_MS, threadId = null } = {}) {
  const threads = threadId ? [{ id: str(threadId) }] : db.prepare('SELECT id FROM threads').all();
  let bursts = 0;
  let posts = 0;
  withTransaction(db, () => {
    for (const t of threads) {
      const rows = db.prepare('SELECT id, user_id, create_at FROM posts WHERE thread_id = ? ORDER BY create_at, seq').all(t.id);
      db.prepare('UPDATE posts SET is_burst=0, burst_id=NULL WHERE thread_id=? AND (is_burst=1 OR burst_id IS NOT NULL)').run(t.id);
      const update = db.prepare('UPDATE posts SET is_burst=1, burst_id=? WHERE id=?');
      for (const group of groupSeries(rows, windowMs)) {
        if (group.length < 2) continue;
        bursts += 1;
        posts += group.length;
        for (const p of group) update.run(group[0].id, p.id);
      }
    }
  });
  return { bursts, posts, window_ms: windowMs };
}

export function expandBurst(db, burstId) {
  return db.prepare('SELECT * FROM posts WHERE burst_id = ? ORDER BY create_at, seq').all(str(burstId));
}

export function burstSummaries(db, threadId) {
  const rows = db.prepare(`SELECT burst_id, COUNT(*) AS c, MIN(create_at) AS f, MAX(create_at) AS l, MIN(user_id) AS u
    FROM posts WHERE thread_id = ? AND burst_id IS NOT NULL GROUP BY burst_id ORDER BY f`).all(str(threadId));
  return rows.map((r) => {
    const items = expandBurst(db, r.burst_id);
    return {
      burst_id: r.burst_id,
      user_id: str(r.u),
      count: num(r.c),
      first_at: num(r.f),
      last_at: num(r.l),
      preview: preview(items[0] && items[0].message, 120),
      post_ids: items.map((p) => p.id),
      expandable: true,
    };
  });
}
