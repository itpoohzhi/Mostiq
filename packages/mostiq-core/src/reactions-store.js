// Единственный владелец записи таблицы reactions в SQLite (DAG/M-MOD-I4).
import { assertValidEmojiName, normalizeEmojiName, SAFE_EMOJI_NAME_RE } from './emoji-aliases.js';
import { num, str } from './util.js';

function hasReactionsTable(db) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='reactions'").get());
}

export function getReactionsByPostIds(db, postIds = [], meUserId = '') {
  const result = new Map();
  const cleanIds = Array.from(new Set(postIds.map((id) => str(id).trim()).filter(Boolean)));
  for (const id of cleanIds) result.set(id, []);
  if (!cleanIds.length || !hasReactionsTable(db)) return result;

  const placeholders = cleanIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT r.post_id, r.user_id, r.emoji_name, r.create_at,
           COALESCE(NULLIF(TRIM(u.display_name), ''), NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), NULLIF(u.username, ''), r.user_id) AS user_label
    FROM reactions r
    LEFT JOIN users u ON u.id = r.user_id
    WHERE r.post_id IN (${placeholders})
    ORDER BY r.create_at ASC, r.user_id ASC
  `).all(...cleanIds);

  const byPostEmoji = new Map();
  const me = str(meUserId).trim();
  for (const row of rows) {
    const postId = str(row.post_id);
    let emojiMap = byPostEmoji.get(postId);
    if (!emojiMap) { emojiMap = new Map(); byPostEmoji.set(postId, emojiMap); }
    const emojiName = normalizeEmojiName(row.emoji_name);
    if (!emojiName) continue;
    let entry = emojiMap.get(emojiName);
    if (!entry) {
      entry = { emoji_name: emojiName, count: 0, me: false, users: [], first_at: num(row.create_at, 0) };
      emojiMap.set(emojiName, entry);
    }
    entry.count += 1;
    if (me && str(row.user_id) === me) entry.me = true;
    const label = str(row.user_label || row.user_id);
    if (label && !entry.users.includes(label)) entry.users.push(label);
    const ts = num(row.create_at, 0);
    if (ts > 0 && (entry.first_at === 0 || ts < entry.first_at)) entry.first_at = ts;
  }

  for (const [postId, emojiMap] of byPostEmoji) {
    const list = Array.from(emojiMap.values()).sort((a, b) => {
      if (a.me !== b.me) return a.me ? -1 : 1;
      if (b.count !== a.count) return b.count - a.count;
      return a.first_at - b.first_at || a.emoji_name.localeCompare(b.emoji_name);
    });
    result.set(postId, list);
  }
  return result;
}

export function listTopReactions(db, { userId = '', limit = 8 } = {}) {
  const max = Math.min(100, Math.max(1, Math.trunc(num(limit, 8))));
  if (!hasReactionsTable(db)) return { items: [], source: 'global' };
  const uid = str(userId).trim();
  const sqlLimit = Math.min(200, max * 4);
  const aggregateSql = `
    SELECT emoji_name, COUNT(*) AS cnt, MAX(create_at) AS last_used_at
    FROM reactions
  `;
  const orderSql = ' GROUP BY emoji_name ORDER BY cnt DESC, last_used_at DESC, emoji_name ASC LIMIT ?';
  let source = 'user';
  let rows = uid
    ? db.prepare(`${aggregateSql} WHERE user_id = ?${orderSql}`).all(uid, sqlLimit)
    : [];
  if (!rows.length) {
    source = 'global';
    rows = db.prepare(`${aggregateSql}${orderSql}`).all(sqlLimit);
  }
  const grouped = new Map();
  for (const row of rows) {
    const name = normalizeEmojiName(row.emoji_name);
    if (!name) continue;
    let item = grouped.get(name);
    if (!item) { item = { emoji_name: name, count: 0, last_used_at: 0 }; grouped.set(name, item); }
    item.count += num(row.cnt, 0);
    item.last_used_at = Math.max(item.last_used_at, num(row.last_used_at, 0));
  }
  const items = [...grouped.values()].sort((a, b) => b.count - a.count
    || b.last_used_at - a.last_used_at
    || (a.emoji_name < b.emoji_name ? -1 : a.emoji_name > b.emoji_name ? 1 : 0)).slice(0, max);
  return { items, source };
}

export function getPostReactions(db, postId, meUserId = '') {
  const id = str(postId).trim();
  return getReactionsByPostIds(db, id ? [id] : [], meUserId).get(id) || [];
}

export function syncPostReactionsSnapshot(db, postId, rawReactions = [], { now = Date.now() } = {}) {
  const id = str(postId).trim();
  if (!id || !hasReactionsTable(db)) return 0;
  db.prepare('DELETE FROM reactions WHERE post_id = ?').run(id);
  if (!Array.isArray(rawReactions) || !rawReactions.length) return 0;

  const insert = db.prepare(`
    INSERT OR REPLACE INTO reactions(post_id, user_id, emoji_name, create_at)
    VALUES(?, ?, ?, ?)
  `);
  let count = 0;
  for (const item of rawReactions) {
    if (!item || typeof item !== 'object') continue;
    const userId = str(item.user_id || item.userId).trim();
    const emojiName = normalizeEmojiName(item.emoji_name || item.emojiName);
    if (!userId || !SAFE_EMOJI_NAME_RE.test(emojiName)) continue;
    insert.run(id, userId, emojiName, num(item.create_at, now));
    count += 1;
  }
  return count;
}

export function applyReactionEvent(db, { kind, post_id, user_id, emoji_name, create_at = Date.now(), meUserId = '' } = {}) {
  if (!hasReactionsTable(db)) return { changed: false, reactions: [] };
  const postId = str(post_id).trim();
  const userId = str(user_id).trim();
  const emojiName = assertValidEmojiName(emoji_name);
  if (!postId || !userId) return { changed: false, reactions: getPostReactions(db, postId, meUserId) };

  let changes = 0;
  if (kind === 'remove') {
    changes = db.prepare('DELETE FROM reactions WHERE post_id = ? AND user_id = ? AND emoji_name = ?')
      .run(postId, userId, emojiName).changes;
  } else {
    changes = db.prepare('INSERT OR REPLACE INTO reactions(post_id, user_id, emoji_name, create_at) VALUES(?, ?, ?, ?)')
      .run(postId, userId, emojiName, num(create_at, Date.now())).changes;
  }
  return {
    changed: changes > 0,
    post_id: postId,
    reactions: getPostReactions(db, postId, meUserId || userId),
  };
}
