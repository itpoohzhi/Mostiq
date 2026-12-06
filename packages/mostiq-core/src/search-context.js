// Контекст и пакетное обогащение результатов поиска без записи в БД.
import { str } from './util.js';
import { RAW_DM_RE, safeAuthorLabel, authorFields } from './author-label.js';
import { userDisplayName } from './normalize.js';
import { extractWebhookMeta } from './reply-meta.js';
import { resolveChannelDisplay } from './passport-auto.js';

function boundary(text, index, direction) {
  if (index > 0 && index < text.length
    && /[\uD800-\uDBFF]/.test(text[index - 1]) && /[\uDC00-\uDFFF]/.test(text[index])) {
    return index + direction;
  }
  return index;
}

function rangesFor(text, query) {
  const folded = text.toLowerCase();
  if (folded.length !== text.length) return [];
  const needle = query.toLowerCase();
  const terms = folded.includes(needle) ? [needle] : needle.split(/\s+/).filter(Boolean);
  const hits = [];
  for (const term of new Set(terms)) {
    let cursor = 0;
    while (term && cursor <= folded.length - term.length) {
      const start = folded.indexOf(term, cursor);
      if (start < 0) break;
      hits.push([start, start + term.length]);
      cursor = start + term.length;
    }
  }
  hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  return hits.filter((hit, index) => !hits.slice(0, index).some((prev) => prev[1] > hit[0]));
}

// Якорь окна: цельная фраза, иначе самое раннее вхождение отдельного слова.
function findAnchor(folded, q) {
  if (!q) return [0, 0];
  const needle = q.toLowerCase();
  const whole = folded.indexOf(needle);
  if (whole >= 0) return [whole, q.length];
  let best = null;
  for (const term of needle.split(/\s+/).filter(Boolean)) {
    const idx = folded.indexOf(term);
    if (idx >= 0 && (!best || idx < best[0])) best = [idx, term.length];
  }
  return best || [0, q.length];
}

export function buildContextSnippet(message, query) {
  const normalized = str(message).replace(/\s+/g, ' ').trim();
  if (!normalized) return { context: '', context_ranges: [] };
  const q = str(query).replace(/\s+/g, ' ').trim();
  const folded = normalized.toLowerCase();
  // При изменении длины регистра не используем смещённые индексы.
  const sameLength = folded.length === normalized.length;
  const [anchor, anchorLength] = sameLength ? findAnchor(folded, q) : [0, q.length];
  const from = boundary(normalized, Math.max(0, anchor - 70), -1);
  const to = boundary(normalized, Math.min(normalized.length, anchor + anchorLength + 130), 1);
  const context = `${from ? '…' : ''}${normalized.slice(from, to)}${to < normalized.length ? '…' : ''}`;
  return {
    context,
    context_ranges: q && sameLength ? rangesFor(context, q) : [],
  };
}

function tableColumns(db, name) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  return exists ? new Set(db.prepare(`PRAGMA table_info(${name})`).all().map((row) => row.name)) : new Set();
}

function loadRows(db, table, columns, ids) {
  const map = new Map();
  if (!columns.has('id')) return map;
  const keys = [...new Set(ids.filter(Boolean))];
  for (let offset = 0; offset < keys.length; offset += 400) {
    const chunk = keys.slice(offset, offset + 400);
    const rows = db.prepare(`SELECT * FROM ${table} WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk);
    for (const row of rows) map.set(row.id, row);
  }
  return map;
}

function peerIds(channel) {
  if (!channel) return [];
  return [channel.peer_user_id, ...(RAW_DM_RE.test(str(channel.name)) ? channel.name.split('__') : [])].filter(Boolean);
}

function safeName(value, id) {
  const label = safeAuthorLabel(value);
  return label === str(id) ? '' : label;
}

function actorFields(match, rawPost, users) {
  const meta = extractWebhookMeta({ props_json: rawPost?.props_json, type: rawPost?.type });
  if (meta?.is_bot || meta?.from_webhook) {
    const author = safeName(meta.name || meta.override_username, match.user_id);
    return {
      author, author_username: '', is_bot: true,
      override_icon_url: meta.iconUrl || meta.override_icon_url || null,
      hydrate_state: author ? 'webhook' : 'unresolved',
    };
  }
  const user = users.get(match.user_id);
  const fields = authorFields({
    author_name: user ? userDisplayName(user) : '',
    author_username: user?.username, author_known: Boolean(user),
  });
  const author = safeName(fields.author, match.user_id);
  return {
    author, author_username: safeName(fields.author_username, match.user_id),
    is_bot: Boolean(user?.is_bot), override_icon_url: null,
    hydrate_state: author ? 'resolved' : 'unresolved',
  };
}

function channelFields(db, channel, users, meId) {
  if (!channel) return { channel_name: null, channel_display_name: null, channel_type: null, is_dm: false, peer_name: null };
  const isDm = channel.type === 'D' || channel.type === 'G' || RAW_DM_RE.test(str(channel.name));
  const peerId = channel.peer_user_id || peerIds(channel).find((id) => id !== meId);
  const peer = users.get(peerId);
  const peerName = isDm ? safeName(channel.peer_name || (peer && userDisplayName(peer)), peerId) : '';
  // Передаём уже загруженное имя, чтобы helper не выполнял запрос на каждый DM.
  const prepared = { ...channel, peer_user_id: '', name: isDm ? '' : channel.name };
  if (peerName) prepared.display_name = peerName;
  if (isDm) {
    prepared.display_name = safeAuthorLabel(prepared.display_name);
    prepared.resolved_display_name = safeAuthorLabel(prepared.resolved_display_name);
  }
  const display = resolveChannelDisplay(db, prepared, meId);
  return {
    channel_name: channel.name || null, channel_display_name: display || null,
    channel_type: ['O', 'P', 'D', 'G'].includes(channel.type) ? channel.type : null,
    is_dm: Boolean(isDm), peer_name: peerName || null,
  };
}

export function enrichSearchGroups(db, groups, rawPostsById, query) {
  if (!groups.length) return groups;
  const channelColumns = tableColumns(db, 'channels');
  const userColumns = tableColumns(db, 'users');
  const threadColumns = tableColumns(db, 'threads');
  const channels = loadRows(db, 'channels', channelColumns, groups.map((g) => g.channel_id));
  const userIds = groups.flatMap((g) => g.matches.map((m) => m.user_id));
  for (const channel of channels.values()) userIds.push(...peerIds(channel));
  const users = loadRows(db, 'users', userColumns, userIds);
  const threads = loadRows(db, 'threads', threadColumns, groups.map((g) => g.thread_id));
  const meId = [...users.values()].find((user) => user.is_me === 1 || user.is_me === true)?.id || '';
  for (const group of groups) {
    Object.assign(group, channelFields(db, channels.get(group.channel_id), users, meId));
    const thread = threads.get(group.thread_id);
    group.reply_count = typeof thread?.reply_count === 'number' ? thread.reply_count : null;
    group.matches_count = group.matches.length;
    if (!str(group.title).trim() || group.title === 'Личная переписка' || RAW_DM_RE.test(str(group.title))) {
      group.title = group.channel_display_name || group.title;
    }
    for (const match of group.matches) {
      const rawPost = rawPostsById.get(match.post_id);
      Object.assign(match, actorFields(match, rawPost, users), buildContextSnippet(rawPost?.message, query));
    }
  }
  return groups;
}
