// Ограниченный GET-only backfill неполных тредов и синхронизация категорий каналов MM.
import { mmGet } from './mm-ro.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { str, num, lower, jsonText } from './util.js';

const inFlightBackfills = new Map();
const cooldownUntilByKey = new Map();

function readEpoch(db) {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'mm_session_epoch'").get();
  return row ? String(row.value) : '';
}

function cleanPostProps(p) {
  const rawProps = p.props && typeof p.props === 'object' && !Array.isArray(p.props) ? p.props : {};
  const rootId = str(p.root_id);
  const fromWebhook = rawProps.from_webhook === true || rawProps.from_webhook === 'true';
  const isBot = rawProps.is_bot === true || rawProps.is_bot === 'true';
  return {
    ...(typeof rawProps.reply_to_post_id === 'string' && rawProps.reply_to_post_id ? { reply_to_post_id: rawProps.reply_to_post_id } : {}),
    ...(rootId ? { root_id: rootId } : {}),
    ...(Array.isArray(rawProps.attachments) ? { attachments: rawProps.attachments } : {}),
    ...(fromWebhook ? { from_webhook: true } : {}),
    ...(isBot ? { is_bot: true } : {}),
    ...(typeof rawProps.override_username === 'string' && rawProps.override_username.trim() ? { override_username: rawProps.override_username.trim() } : {}),
    ...(typeof rawProps.override_icon_url === 'string' && rawProps.override_icon_url.trim() ? { override_icon_url: rawProps.override_icon_url.trim() } : {}),
  };
}

export function collectIncompleteThreadIds(db, maxThreads = 20) {
  const rows = db.prepare(`
    SELECT t.id, t.root_post_id, t.reply_count, COUNT(p.id) AS local_count,
      EXISTS(SELECT 1 FROM posts rp WHERE rp.id = t.root_post_id) AS has_root
    FROM threads t
    LEFT JOIN posts p ON p.thread_id = t.id
    GROUP BY t.id
    HAVING has_root = 0 OR local_count < (t.reply_count + 1)
    ORDER BY t.last_post_at DESC, t.id DESC
    LIMIT ?
  `).all(Math.max(1, num(maxThreads, 20)));
  return rows.map((r) => str(r.root_post_id || r.id)).filter(Boolean);
}

function ingestThreadPosts(db, posts, stmts, rootId, state) {
  let added = 0;
  for (const p of posts) {
    if (state.totalFetched >= state.maxPosts) break;
    state.totalFetched += 1;
    const msg = str(p.message);
    const msgLower = lower(msg);
    const tid = str(p.root_id) || str(p.id);
    const fileIds = Array.isArray(p.file_ids) ? p.file_ids.filter((v) => typeof v === 'string' && v) : [];
    const res = stmts.insPost.run(
      state.nextSeq + 1, p.id, tid, str(p.channel_id), str(p.user_id),
      num(p.create_at), num(p.update_at), msg, msgLower, str(p.type),
      jsonText(cleanPostProps(p), {}), jsonText(fileIds, []),
    );
    if (res.changes > 0) {
      state.nextSeq += 1;
      state.inserted += 1;
      added += 1;
      try { stmts.insFts.run(p.id, tid, msgLower); } catch { /* fts optional */ }
    }
    if (tid === rootId) state.maxCreateAt = Math.max(state.maxCreateAt, num(p.create_at, 0));
    if (p.id === rootId && num(p.reply_count, 0) > 0) {
      db.prepare('UPDATE threads SET reply_count = MAX(reply_count, ?) WHERE id = ?').run(num(p.reply_count), rootId);
    }
  }
  return added;
}

export async function backfillThreadFromMm(db, threadId, {
  mmUrl, token, fetchImpl = globalThis.fetch, maxPages = 10, maxPosts = 600, deadlineMs = 10000,
} = {}) {
  const rootId = str(threadId);
  if (!rootId || !mmUrl || !token) return { ok: false, inserted: 0, reason: 'missing_session' };
  const startEpoch = readEpoch(db);
  const startedAt = Date.now();
  let page = 0;
  let cursorPostId = '';
  const maxSeqRow = db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM posts').get();
  const state = { nextSeq: num(maxSeqRow?.max_seq, 0), inserted: 0, totalFetched: 0, maxPosts, maxCreateAt: 0 };
  const stmts = {
    insPost: db.prepare(`INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,NULL)
      ON CONFLICT(id) DO UPDATE SET props_json=excluded.props_json, file_ids_json=excluded.file_ids_json,
      message=excluded.message, message_lower=excluded.message_lower, update_at=MAX(posts.update_at, excluded.update_at)`),
    insFts: db.prepare('INSERT OR IGNORE INTO posts_fts(post_id,thread_id,message_lower) VALUES(?,?,?)'),
  };
  while (page < maxPages && state.totalFetched < maxPosts && (Date.now() - startedAt) < deadlineMs) {
    if (startEpoch !== readEpoch(db)) return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH', inserted: state.inserted };
    const qs = cursorPostId ? `?perPage=60&fromPost=${encodeURIComponent(cursorPostId)}` : '?perPage=60';
    const data = await mmGet(`/api/v4/posts/${encodeURIComponent(rootId)}/thread${qs}`, { token, fetchImpl, baseUrl: mmUrl });
    if (startEpoch !== readEpoch(db)) return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH', inserted: state.inserted };
    const postMap = data?.posts && typeof data.posts === 'object' ? data.posts : {};
    const posts = Object.values(postMap).filter(Boolean).sort((a, b) => num(a.create_at) - num(b.create_at));
    if (!posts.length) break;
    const addedThisPage = ingestThreadPosts(db, posts, stmts, rootId, state);
    page += 1;
    const nextCursor = str(data?.next_post_id || data?.prev_post_id);
    if (!nextCursor || nextCursor === cursorPostId || posts.length < 60 || addedThisPage === 0) break;
    cursorPostId = nextCursor;
  }
  if (state.maxCreateAt > 0 && startEpoch === readEpoch(db)) {
    db.prepare('UPDATE threads SET last_post_at = MAX(last_post_at, ?) WHERE id = ?').run(state.maxCreateAt, rootId);
  }
  return { ok: true, inserted: state.inserted, total_fetched: state.totalFetched, pages: page };
}

export function scheduleBackgroundThreadBackfill({
  db, threadId, mmUrl, token, fetchImpl = globalThis.fetch, emit, cooldownMs = 60000,
} = {}) {
  const tid = str(threadId);
  if (!tid || !mmUrl || !token) return null;
  const epoch = readEpoch(db);
  const key = `${epoch}:${tid}`;
  if (inFlightBackfills.has(key)) return inFlightBackfills.get(key);
  const until = cooldownUntilByKey.get(key) || 0;
  if (Date.now() < until) return null;

  const job = backfillThreadFromMm(db, tid, { mmUrl, token, fetchImpl })
    .then((res) => {
      cooldownUntilByKey.set(key, Date.now() + cooldownMs);
      if (res.ok && res.inserted > 0 && typeof emit === 'function') {
        emit('thread_updated', { thread_id: tid, inserted: res.inserted });
      }
      return res;
    })
    .catch(() => {
      cooldownUntilByKey.set(key, Date.now() + cooldownMs);
      return { ok: false, inserted: 0 };
    })
    .finally(() => {
      inFlightBackfills.delete(key);
    });
  inFlightBackfills.set(key, job);
  return job;
}

export async function syncTeamCategoriesRo(db, teamId, { mmUrl, token, fetchImpl = globalThis.fetch } = {}) {
  if (!teamId || !mmUrl || !token) return 0;
  try {
    const data = await mmGet(`/api/v4/users/me/teams/${encodeURIComponent(teamId)}/channels/categories`, { token, fetchImpl, baseUrl: mmUrl });
    const list = Array.isArray(data?.categories) ? data.categories : (Array.isArray(data) ? data : []);
    if (!list.length) return 0;
    const ins = db.prepare(`INSERT INTO channel_categories(id, team_id, display_name, type, sort_order, collapsed, channel_ids_json, updated_at)
      VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name, type=excluded.type,
      sort_order=excluded.sort_order, collapsed=excluded.collapsed, channel_ids_json=excluded.channel_ids_json, updated_at=excluded.updated_at`);
    const now = Date.now();
    let count = 0;
    list.forEach((cat, idx) => {
      const id = str(cat?.id);
      if (!id) return;
      const chIds = Array.isArray(cat.channel_ids) ? cat.channel_ids.filter((x) => typeof x === 'string') : [];
      ins.run(id, str(cat.team_id || teamId), str(cat.display_name || cat.type || 'Категория'), str(cat.type, 'custom'), num(cat.sort_order, idx), cat.collapsed ? 1 : 0, jsonText(chIds, []), now);
      count += 1;
    });
    setAppSetting(db, 'mm_categories_synced_at', now, now);
    return count;
  } catch {
    return num(getAppSetting(db, 'mm_categories_synced_at', 0)) ? 0 : 0;
  }
}
