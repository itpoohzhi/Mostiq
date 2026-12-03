// RO-импорт: дедупликация по id, автосоздание тредов, пересчёт агрегатов, бурсты, уведомления.
import { openReadOnlySnapshot, withTransaction, getMeta, setMeta } from './db.js';
import { normalizeUser, normalizeChannel, normalizePost, normalizeThread, dmPeerId, userDisplayName } from './normalize.js';
import { normalizeBundle, readIndexDir, readSnapshot } from './sources.js';
import { computeBursts, BURST_WINDOW_MS } from './bursts.js';
import { generateNotifications } from './notifications.js';
import { resolveIndexPath } from './paths.js';
import { extractPostMentions, recomputeThreadReplyState } from './reply-state-projector.js';
import { str, num, lower, jsonText, preview } from './util.js';

export function upsertUser(db, u, now) {
  db.prepare(`INSERT INTO users(id,username,first_name,last_name,nickname,display_name,is_me,raw_json,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name,
      last_name=excluded.last_name, nickname=excluded.nickname, display_name=excluded.display_name,
      is_me=MAX(users.is_me, excluded.is_me), raw_json=excluded.raw_json, updated_at=excluded.updated_at`)
    .run(u.id, u.username, u.first_name, u.last_name, u.nickname, u.display_name, u.is_me, u.raw_json, now);
}

export function upsertChannel(db, c, now) {
  db.prepare(`INSERT INTO channels(id,team_id,type,name,display_name,resolved_display_name,peer_user_id,is_muted,raw_json,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET team_id=excluded.team_id, type=excluded.type, name=excluded.name,
      display_name=excluded.display_name, resolved_display_name=excluded.resolved_display_name,
      peer_user_id=excluded.peer_user_id, is_muted=excluded.is_muted, raw_json=excluded.raw_json, updated_at=excluded.updated_at`)
    .run(c.id, c.team_id, c.type, c.name, c.display_name, c.resolved_display_name, c.peer_user_id, c.is_muted, c.raw_json, now);
}

export function upsertPost(db, p) {
  const existing = db.prepare('SELECT seq FROM posts WHERE id = ?').get(p.id);
  if (existing) {
    db.prepare(`UPDATE posts SET thread_id=?, channel_id=?, user_id=?, create_at=?, update_at=?, message=?,
      message_lower=?, type=?, props_json=?, file_ids_json=?, raw_json=? WHERE id=?`)
      .run(p.thread_id, p.channel_id, p.user_id, p.create_at, p.update_at, p.message, p.message_lower,
        p.type, p.props_json, p.file_ids_json, p.raw_json, p.id);
  } else {
    db.prepare(`INSERT INTO posts(id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,raw_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(p.id, p.thread_id, p.channel_id, p.user_id, p.create_at, p.update_at, p.message, p.message_lower,
        p.type, p.props_json, p.file_ids_json, p.raw_json);
  }
  db.prepare('DELETE FROM posts_fts WHERE post_id = ?').run(p.id);
  db.prepare('INSERT INTO posts_fts(post_id,thread_id,message_lower) VALUES(?,?,?)').run(p.id, p.thread_id, p.message_lower);
  db.prepare('INSERT INTO threads(id,channel_id,root_post_id) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING')
    .run(p.thread_id, p.channel_id, p.thread_id);
  return { inserted: !existing, thread_id: p.thread_id };
}

export function upsertThread(db, t, now) {
  db.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,
      first_post_at,last_post_at,unread_count,mentions_count,is_following,raw_json,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET channel_id=excluded.channel_id,
      author_id=COALESCE(NULLIF(excluded.author_id,''), threads.author_id),
      title=COALESCE(NULLIF(excluded.title,''), threads.title),
      unread_count=excluded.unread_count, mentions_count=excluded.mentions_count,
      is_following=excluded.is_following, raw_json=excluded.raw_json, updated_at=excluded.updated_at`)
    .run(t.id, t.channel_id, t.root_post_id, t.author_id, t.title, t.reply_count, t.participants_json,
      t.first_post_at, t.last_post_at, t.unread_count, t.mentions_count, t.is_following, t.raw_json, now);
}

export function recomputeThread(db, threadId, now) {
  const agg = db.prepare('SELECT COUNT(*) AS c, MIN(create_at) AS f, MAX(create_at) AS l FROM posts WHERE thread_id = ?').get(threadId);
  const parts = db.prepare("SELECT DISTINCT user_id FROM posts WHERE thread_id = ? AND user_id <> '' ORDER BY user_id")
    .all(threadId).map((r) => r.user_id);
  const root = db.prepare('SELECT user_id, message, channel_id FROM posts WHERE id = ?').get(threadId);
  const count = num(agg && agg.c);
  db.prepare(`UPDATE threads SET reply_count=?, participants_json=?, first_post_at=?, last_post_at=?,
      author_id=COALESCE(NULLIF(author_id,''),?), channel_id=COALESCE(NULLIF(channel_id,''),?),
      title=COALESCE(NULLIF(title,''),?), updated_at=? WHERE id=?`)
    .run(Math.max(0, count - 1), jsonText(parts, []), num(agg && agg.f), num(agg && agg.l),
      str(root && root.user_id), str(root && root.channel_id), preview(root && root.message, 80), now, threadId);
}

export function ingestBundle(db, input, { now = Date.now(), meId = '', burstWindowMs = BURST_WINDOW_MS, notify = true, onNotify } = {}) {
  const bundle = normalizeBundle(input);
  const me = str(bundle.meId || meId || getMeta(db, 'me_user_id'));
  if (me) setMeta(db, 'me_user_id', me);
  const stats = { users: 0, channels: 0, posts_inserted: 0, posts_updated: 0, threads: 0, bursts: 0, notifications: 0 };
  const touched = new Set();
  withTransaction(db, () => {
    for (const raw of bundle.users) {
      const u = normalizeUser(raw, me);
      if (u) { upsertUser(db, u, now); stats.users += 1; }
    }
    const users = new Map(db.prepare('SELECT * FROM users').all().map((r) => [r.id, r]));
    const meUsername = str(users.get(me)?.username);
    for (const raw of bundle.channels) {
      const c = normalizeChannel(raw, { meId: me, users });
      if (c) { upsertChannel(db, c, now); stats.channels += 1; }
    }
    for (const raw of bundle.posts) {
      const p = normalizePost(raw);
      if (!p) continue;
      const res = upsertPost(db, p);
      if (me) extractPostMentions(db, p, me, meUsername);
      stats[res.inserted ? 'posts_inserted' : 'posts_updated'] += 1;
      touched.add(p.thread_id);
    }
    for (const raw of bundle.threads) {
      const t = normalizeThread(raw);
      if (t) { upsertThread(db, t, now); stats.threads += 1; touched.add(t.id); }
    }
    for (const id of touched) recomputeThread(db, id, now);
    if (me) for (const id of touched) recomputeThreadReplyState(db, id, { meId: me, meUsername, now, source: 'import' });
  });
  stats.bursts = computeBursts(db, { windowMs: burstWindowMs }).bursts;
  if (notify) stats.notifications = generateNotifications(db, { meId: me, now, onNotify }).events.length;
  return stats;
}

export function ingestFromIndex(db, { dir, env = process.env, ...opts } = {}) {
  return ingestBundle(db, readIndexDir(dir || resolveIndexPath(env)), opts);
}

export function ingestFromSnapshot(db, file, opts = {}) {
  return ingestBundle(db, readSnapshot(file), opts);
}

// Стриминговый батчевый импорт больших SQLite-снапшотов (400k+ постов) без удержания массива в RAM.
export function ingestSnapshotFast(
  db,
  file,
  { now = Date.now(), meId = '', batchSize = 5000, buildFts = true, burstThreadsLimit = 500 } = {},
) {
  const src = openReadOnlySnapshot(file);
  const stats = { users: 0, channels: 0, posts_inserted: 0, threads: 0, fts_rows: 0, bursts: 0, me_user_id: '' };
  try {
    const tables = new Set(
      src.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map((r) => r.name),
    );
    let resolvedMe = str(meId || getMeta(db, 'me_user_id'));
    if (!resolvedMe && tables.has('posts')) {
      const dmFreq = new Map();
      const dmRows = src.prepare("SELECT DISTINCT channel_name FROM posts WHERE channel_type = 'D' AND channel_name LIKE '%__%'").all();
      for (const r of dmRows) {
        const parts = str(r.channel_name).split('__').filter(Boolean);
        if (parts.length === 2) {
          for (const part of parts) dmFreq.set(part, (dmFreq.get(part) || 0) + 1);
        }
      }
      let bestId = '';
      let bestCount = 1;
      for (const [uid, cnt] of dmFreq.entries()) {
        if (cnt > bestCount) { bestCount = cnt; bestId = uid; }
      }
      if (bestId) resolvedMe = bestId;
    }
    if (resolvedMe) setMeta(db, 'me_user_id', resolvedMe);
    stats.me_user_id = resolvedMe;

    withTransaction(db, () => {
      if (tables.has('users')) {
        const stmt = db.prepare(`INSERT INTO users(id,username,first_name,last_name,nickname,display_name,is_me,raw_json,updated_at)
          VALUES(?,?,?,?,?,?,?,'{}',?)
          ON CONFLICT(id) DO UPDATE SET username=excluded.username, display_name=excluded.display_name,
            is_me=MAX(users.is_me, excluded.is_me), updated_at=excluded.updated_at`);
        for (const r of src.prepare('SELECT * FROM users').all()) {
          const u = normalizeUser(r, resolvedMe);
          if (!u) continue;
          stmt.run(u.id, u.username, u.first_name, u.last_name, u.nickname, u.display_name, u.is_me, now);
          stats.users += 1;
        }
      }

      const usersMap = new Map(db.prepare('SELECT * FROM users').all().map((r) => [r.id, r]));
      const chSeen = new Map();
      if (tables.has('sources')) {
        for (const r of src.prepare('SELECT * FROM sources').all()) {
          if (r.channel_id) chSeen.set(r.channel_id, r);
        }
      }
      if (tables.has('posts')) {
        for (const r of src.prepare('SELECT DISTINCT channel_id, channel_name, channel_display_name, channel_type, team_id FROM posts WHERE channel_id IS NOT NULL').all()) {
          if (!chSeen.has(r.channel_id)) chSeen.set(r.channel_id, r);
        }
      }
      const chStmt = db.prepare(`INSERT INTO channels(id,team_id,type,name,display_name,resolved_display_name,peer_user_id,is_muted,raw_json,updated_at)
        VALUES(?,?,?,?,?,?,?,0,'{}',?)
        ON CONFLICT(id) DO UPDATE SET type=excluded.type, name=excluded.name,
          display_name=excluded.display_name, resolved_display_name=excluded.resolved_display_name,
          peer_user_id=excluded.peer_user_id, updated_at=excluded.updated_at`);
      for (const rawCh of chSeen.values()) {
        const type = str(rawCh.channel_type || rawCh.type, 'O').toUpperCase();
        const name = str(rawCh.channel_name || rawCh.name);
        const display = str(rawCh.channel_display_name || rawCh.display_name);
        let peer = null;
        let resolved = display || name || rawCh.channel_id;
        if (type === 'D') {
          peer = dmPeerId({ channel_name: name }, resolvedMe) || null;
          const peerLabel = userDisplayName(usersMap.get(peer));
          const candidate = (display && lower(display) !== 'me') ? display : peerLabel;
          resolved = candidate && lower(candidate) !== 'me' ? candidate : (peer ? `ЛС ${peer}` : 'Личные сообщения');
          if (peer && resolvedMe && peer === resolvedMe) resolved = 'Заметки (вы)';
        }
        chStmt.run(str(rawCh.channel_id), str(rawCh.team_id), type, name, display, resolved, peer, now);
        stats.channels += 1;
      }
    });

    const meUsername = resolvedMe ? str(db.prepare('SELECT username FROM users WHERE id = ?').get(resolvedMe)?.username) : '';
    if (tables.has('posts')) {
      const insertPost = db.prepare(`INSERT OR IGNORE INTO posts(id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,raw_json)
        VALUES(?,?,?,?,?,?,?,?,'','{}',?,'{}')`);
      const batchStmt = src.prepare(`SELECT rowid AS _rid, post_id, root_id, channel_id, author_id, create_at, update_at, message, file_ids_json
        FROM posts WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`);
      let lastRid = 0;
      for (;;) {
        const batch = batchStmt.all(lastRid, batchSize);
        if (!batch.length) break;
        withTransaction(db, () => {
          for (const r of batch) {
            const id = str(r.post_id);
            if (!id) continue;
            const threadId = str(r.root_id) || id;
            const msg = str(r.message);
            const info = insertPost.run(
              id, threadId, str(r.channel_id), str(r.author_id),
              num(r.create_at), num(r.update_at), msg, lower(msg),
              str(r.file_ids_json, '[]'),
            );
            if (resolvedMe && msg.includes('@')) extractPostMentions(db, { id, thread_id: threadId, channel_id: str(r.channel_id), user_id: str(r.author_id), create_at: num(r.create_at), message: msg }, resolvedMe, meUsername);
            stats.posts_inserted += num(info.changes);
          }
        });
        lastRid = num(batch[batch.length - 1]._rid);
        if (batch.length < batchSize) break;
      }
    }

    withTransaction(db, () => {
      db.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,first_post_at,last_post_at,last_reply_at,updated_at)
        SELECT p.thread_id,
               MAX(p.channel_id),
               p.thread_id,
               COALESCE((SELECT r.user_id FROM posts r WHERE r.id = p.thread_id LIMIT 1), MIN(p.user_id)),
               SUBSTR(COALESCE((SELECT r.message FROM posts r WHERE r.id = p.thread_id LIMIT 1), MIN(p.message)), 1, 80),
               MAX(0, COUNT(*) - 1),
               MIN(p.create_at),
               MAX(p.create_at),
               MAX(CASE WHEN p.id != p.thread_id THEN p.create_at ELSE 0 END),
               ?
        FROM posts p
        GROUP BY p.thread_id
        ON CONFLICT(id) DO UPDATE SET
          reply_count = excluded.reply_count,
          first_post_at = excluded.first_post_at,
          last_post_at = excluded.last_post_at,
          last_reply_at = MAX(threads.last_reply_at, excluded.last_reply_at),
          updated_at = excluded.updated_at`).run(now);
      stats.threads = num(db.prepare('SELECT COUNT(*) AS c FROM threads').get()?.c);

      db.prepare(`INSERT OR IGNORE INTO thread_passports(thread_id,title,title_locked,title_source,gist,pain_points_json,status,updated_at)
        SELECT t.id,
               CASE WHEN LENGTH(TRIM(t.title)) > 0 THEN REPLACE(SUBSTR(TRIM(t.title), 1, 72), CHAR(10), ' ') ELSE ('Тред #' || SUBSTR(t.id, 1, 8)) END,
               0,
               'auto',
               CASE WHEN LENGTH(TRIM(t.title)) > 0 THEN REPLACE(SUBSTR(TRIM(t.title), 1, 160), CHAR(10), ' ') ELSE 'Контекст треда' END,
               '[]',
               'new',
               ?
        FROM threads t`).run(now);
    });

    if (buildFts) {
      const ftsCount = num(db.prepare('SELECT COUNT(*) AS c FROM posts_fts').get()?.c);
      withTransaction(db, () => {
        if (ftsCount === 0) {
          db.exec('INSERT INTO posts_fts(post_id,thread_id,message_lower) SELECT id, thread_id, message_lower FROM posts');
        } else {
          db.exec(`INSERT INTO posts_fts(post_id,thread_id,message_lower)
            SELECT p.id, p.thread_id, p.message_lower FROM posts p
            WHERE NOT EXISTS (SELECT 1 FROM posts_fts f WHERE f.post_id = p.id)`);
        }
      });
      stats.fts_rows = num(db.prepare('SELECT COUNT(*) AS c FROM posts_fts').get()?.c);
    }

    if (burstThreadsLimit > 0) {
      const topIds = db.prepare('SELECT id FROM threads ORDER BY last_post_at DESC LIMIT ?').all(burstThreadsLimit);
      for (const row of topIds) {
        stats.bursts += computeBursts(db, { threadId: row.id }).bursts;
        if (resolvedMe) recomputeThreadReplyState(db, row.id, { meId: resolvedMe, meUsername, now, source: 'import' });
      }
    }
    return stats;
  } finally {
    src.close();
  }
}

export function ingestFixtures(db, fixtures, opts = {}) {
  return ingestBundle(db, fixtures, opts);
}
