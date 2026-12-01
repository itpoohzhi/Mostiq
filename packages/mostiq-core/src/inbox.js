// Inbox / просмотр треда / explain / visited-история / профиль me.
import { decide, listMuteRules, replay } from './anti-noise.js';
import { burstSummaries } from './bursts.js';
import { readMeUserId, resolveSelf } from './identity.js';
import { getPassport } from './passport.js';
import { buildAutoPassport, hasUsersTable, resolveChannelDisplay } from './passport-auto.js';
import { buildReplyMetaIndex, resolvePostRootId } from './reply-meta.js';
import { evaluateNeedsReply, queryNeedsReplyCandidates } from './reply-policy.js';
import { getTriage } from './triage.js';
import { decideNotification, ensureChannelNotifyColumns, mapEvent } from './notifications.js';
import { getAppSetting } from './notification-settings.js';
import { userDisplayName } from './normalize.js';
import { str, num, parseJson, preview, clampInt, fail } from './util.js';
import { markVisited, listVisited, clearVisited } from './visited.js';

const RAW_DM_RE = /^\S+__\S+$/;
const RAW_MM_ID_RE = /^[a-z0-9]{26}$/;
const cleanLabel = (v) => { const s = str(v).trim(); return s && !RAW_DM_RE.test(s) && !RAW_MM_ID_RE.test(s) ? s : ''; };

export function listSearchVisited(db, { limit = 100 } = {}) {
  return listVisited(db, { limit });
}

export function markSearchVisited(db, body = {}, { now = Date.now() } = {}) {
  const threadId = str(body.thread_id ?? body.threadId ?? body.post_id ?? body.postId ?? body.id);
  if (!threadId) throw fail(400, 'THREAD_ID_REQUIRED', 'Обязателен thread_id');
  const query = str(body.query ?? body.last_query ?? body.q);
  const targetType = body.target_type === 'post' ? 'post' : 'thread';
  const targetId = str(body.target_id, threadId);
  const row = markVisited(db, { target_type: targetType, target_id: targetId, thread_id: threadId, last_query: query, now });
  return { visited: true, ...row, query: row.last_query };
}

export function clearSearchVisited(db, threadId = '') {
  const id = str(threadId);
  const res = clearVisited(db, id ? { target_type: 'thread', target_id: id } : {});
  return { ok: true, ...res, thread_id: id || null };
}

export function enrichSearchResult(db, result, { useLlm = false } = {}) {
  const visitedSet = new Set(listSearchVisited(db, { limit: 500 }).map((v) => v.thread_id));
  const mapEntry = (item) => {
    const tid = str(item.thread_id || item.threadId || item.id);
    const passport = tid ? getPassport(db, tid) : null;
    const llmStatus = item.llm_status ?? (passport && (passport.title_source === 'llm' || str(passport.summary)) ? 'enriched' : (useLlm ? 'pending' : 'none'));
    return { ...item, visited: item.visited !== undefined ? Boolean(item.visited) : visitedSet.has(tid), llm_status: llmStatus };
  };
  if (Array.isArray(result)) return result.map(mapEntry);
  if (Array.isArray(result?.groups)) {
    const groups = result.groups.map(mapEntry);
    return { ...result, groups, items: Array.isArray(result.items) ? result.items.map(mapEntry) : groups };
  }
  if (Array.isArray(result?.items)) return { ...result, items: result.items.map(mapEntry) };
  if (Array.isArray(result?.results)) return { ...result, results: result.results.map(mapEntry) };
  return result;
}

export function getMeInfo(db) {
  const meId = str(readMeUserId(db));
  const user = meId ? db.prepare('SELECT * FROM users WHERE id = ?').get(meId) : db.prepare("SELECT * FROM users WHERE id = 'me'").get();
  const mmUser = !user ? getAppSetting(db, 'mm_user', null) : null;
  const src = user || (mmUser && typeof mmUser === 'object' ? mmUser : null);
  return {
    me_id: meId || (src ? str(src.id) : null),
    user: src ? { id: str(src.id), username: str(src.username), display_name: userDisplayName(src), first_name: str(src.first_name), last_name: str(src.last_name), nickname: str(src.nickname), email: str(src.email) } : null,
  };
}

export function mapThread(t) {
  return {
    id: t.id, channel_id: t.channel_id, root_post_id: t.root_post_id, author_id: t.author_id,
    title: str(t.title), reply_count: num(t.reply_count), participants: parseJson(t.participants_json, []),
    first_post_at: num(t.first_post_at), last_post_at: num(t.last_post_at),
    unread_count: num(t.unread_count), mentions_count: num(t.mentions_count), is_following: num(t.is_following),
  };
}

export function mapPost(p, meId = '', replyMetaByPostId = null) {
  const q = replyMetaByPostId?.get(p.id) || {};
  return {
    seq: num(p.seq), id: p.id, thread_id: p.thread_id, channel_id: p.channel_id, user_id: str(p.user_id),
    root_id: resolvePostRootId(p), is_me: resolveSelf(p, meId),
    author: cleanLabel(p.author_name) || 'Участник',
    create_at: num(p.create_at), update_at: num(p.update_at), message: str(p.message), type: str(p.type),
    props: parseJson(p.props_json, {}), file_ids: parseJson(p.file_ids_json, []),
    is_burst: num(p.is_burst), burst_id: p.burst_id || null,
    reply_to_post_id: str(q.reply_to_post_id), reply_to_author: str(q.reply_to_author),
    reply_to_excerpt: str(q.reply_to_excerpt), reply_to_missing: Boolean(q.reply_to_missing),
  };
}

export function collapsePosts(posts, expandBursts = false, meId = '', replyMetaIndex = null) {
  const items = [];
  for (const p of posts) {
    const last = items[items.length - 1];
    if (p.burst_id && last && last.type === 'burst' && last.burst_id === p.burst_id) {
      last.count += 1;
      last.last_at = num(p.create_at);
      last.all_posts.push(mapPost(p, meId, replyMetaIndex));
      continue;
    }
    if (p.burst_id) {
      items.push({
        type: 'burst', burst_id: p.burst_id, user_id: p.user_id, count: 1,
        first_at: num(p.create_at), last_at: num(p.create_at), preview: preview(p.message, 120),
        expandable: true, all_posts: [mapPost(p, meId, replyMetaIndex)],
      });
    } else {
      items.push({ type: 'post', post: mapPost(p, meId, replyMetaIndex) });
    }
  }
  return items.map(({ all_posts, ...rest }) => (all_posts
    ? { ...rest, expanded: !!expandBursts, posts: expandBursts ? all_posts : [all_posts[0]] }
    : rest));
}

function inboxItem(db, t, decision, triage, meId = '', includeBursts = false, meUsername = '', now = Date.now()) {
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(t.channel_id);
  const passport = getPassport(db, t.id);
  const last = db.prepare('SELECT message, user_id FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(t.id);
  const author = hasUsersTable(db) ? db.prepare('SELECT * FROM users WHERE id = ?').get(t.author_id) : null;
  const authorLabel = userDisplayName(author);
  const lastUid = last ? str(last.user_id) : '';
  const isDm = str(channel?.type) === 'D' || RAW_DM_RE.test(str(channel?.name)) || RAW_DM_RE.test(str(t.channel_id));
  const channelLabel = cleanLabel(resolveChannelDisplay(db, channel, meId, cleanLabel(authorLabel))) || (isDm ? 'Личные сообщения' : 'Канал');
  const replyEval = evaluateNeedsReply(db, t, channel, { meId, meUsername, triage, passport, lastUid, now });
  return {
    thread_id: t.id, channel_id: t.channel_id, channel_name: channelLabel, resolved_display_name: channelLabel,
    channel_type: channel ? str(channel.type) : '',
    channel_notify_enabled: channel ? num(channel.notify_enabled, 1) : 1, channel_sound_enabled: channel ? num(channel.sound_enabled, 0) : 0, channel_is_alert: channel ? num(channel.is_alert, 0) : 0,
    author_id: str(t.author_id), author_name: userDisplayName(author),
    title: str(passport && passport.title) || cleanLabel(t.title) || preview(last && last.message, 80) || 'Тред без заголовка',
    title_source: passport ? passport.title_source : 'auto', title_locked: passport ? passport.title_locked : 0, status: passport ? passport.status : 'new',
    triage_status: (triage.status && triage.status !== 'inbox') ? triage.status : (passport?.status || triage.status),
    snooze_until: triage.snooze_until, pinned: triage.pinned,
    reply_count: num(t.reply_count), unread_count: num(t.unread_count), mentions_count: num(t.mentions_count),
    participants: [], first_post_at: num(t.first_post_at), last_post_at: num(t.last_post_at),
    last_user_id: lastUid, last_is_me: Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId))),
    needs_reply: replyEval.needsReply, needs_reply_code: replyEval.code, needs_reply_reason: replyEval.reason,
    preview: preview(last && last.message, 160),
    bursts: includeBursts ? burstSummaries(db, t.id) : [],
    hidden: decision.hidden, decision,
  };
}

function queryTabCandidates(db, tab, meId, meUsername, scanLimit) {
  if (tab === 'pinned') {
    return db.prepare('SELECT t.* FROM threads t JOIN triage_state ts ON ts.thread_id = t.id WHERE ts.pinned = 1 ORDER BY t.last_post_at DESC, t.id DESC LIMIT ?').all(scanLimit);
  }
  const ftsMention = meUsername ? `"@${meUsername.toLowerCase().replace(/"/g, '')}"` : '';
  if (tab === 'mentions') {
    if (ftsMention) {
      return db.prepare('SELECT t.* FROM threads t WHERE t.mentions_count > 0 OR t.id IN (SELECT DISTINCT thread_id FROM posts_fts WHERE posts_fts MATCH ?) ORDER BY t.last_post_at DESC, t.id DESC LIMIT ?').all(ftsMention, scanLimit);
    }
    return db.prepare('SELECT * FROM threads WHERE mentions_count > 0 ORDER BY last_post_at DESC, id DESC LIMIT ?').all(scanLimit);
  }
  if (tab === 'needs_reply') return queryNeedsReplyCandidates(db, meId, meUsername, scanLimit);
  return db.prepare('SELECT * FROM threads ORDER BY last_post_at DESC, id DESC LIMIT ?').all(scanLimit);
}

export function buildInbox(db, { now = Date.now(), includeHidden = false, includeDone = false, tab = 'all', limit = 50 } = {}) {
  ensureChannelNotifyColumns(db);
  const max = clampInt(limit, 1, 500, 50);
  const meInfo = getMeInfo(db); const meId = str(meInfo.me_id); const meUsername = str(meInfo.user?.username);
  const includeBursts = num(db.prepare('SELECT COUNT(*) AS c FROM threads').get()?.c) <= 500;
  const rows = queryTabCandidates(db, tab, meId, meUsername, max * 4);
  const rules = listMuteRules(db);
  const items = [];
  const counters = { hidden: 0, snoozed: 0, done: 0 };
  for (const t of rows) {
    const decision = rules.length ? replay(rules, { threadId: t.id, channelId: t.channel_id, userId: t.author_id }, { now }) : { hidden: false, reason: 'no_rules', candidates: [] };
    const triage = getTriage(db, t.id);
    if (decision.hidden) { counters.hidden += 1; if (!includeHidden && tab !== 'muted') continue; }
    if (tab === 'muted' && !decision.hidden) continue;
    if (tab === 'pinned' && !triage.pinned) continue;
    if (tab === 'unread' && num(t.unread_count) <= 0) continue;
    if (['done', 'archived'].includes(triage.status)) { counters.done += 1; if (!includeDone) continue; }
    if (triage.status === 'snoozed' && triage.snooze_until > now) { counters.snoozed += 1; if (!includeDone) continue; }
    const item = inboxItem(db, t, decision, triage, meId, includeBursts, meUsername, now);
    if (tab === 'needs_reply' && !item.needs_reply) continue;
    items.push(item);
    if (items.length >= max) break;
  }
  return { items, total: items.length, counters, include_hidden: !!includeHidden, me_user_id: meId, generated_at: now };
}

export function listChannels(db, { limit = 500 } = {}) {
  ensureChannelNotifyColumns(db);
  const max = clampInt(limit, 1, 2000, 500);
  const rows = db.prepare(`SELECT c.id, c.type, c.name, c.display_name, c.resolved_display_name,
      c.notify_enabled, c.sound_enabled, c.is_alert,
      COUNT(t.id) AS threads_count, COALESCE(SUM(t.unread_count), 0) AS unread_count,
      COALESCE(MAX(t.last_post_at), 0) AS last_post_at
    FROM channels c LEFT JOIN threads t ON t.channel_id = c.id
    GROUP BY c.id ORDER BY last_post_at DESC, c.id ASC LIMIT ?`).all(max);
  const meId = str(getMeInfo(db).me_id);
  const channels = rows.map((r) => ({
    id: r.id, type: str(r.type), name: str(r.name),
    display_name: resolveChannelDisplay(db, r, meId) || str(r.id),
    notify_enabled: num(r.notify_enabled, 1), sound_enabled: num(r.sound_enabled, 0), is_alert: num(r.is_alert, 0),
    threads_count: num(r.threads_count, 0), unread_count: num(r.unread_count, 0), last_post_at: num(r.last_post_at, 0),
  }));
  return { channels, total: channels.length };
}

export function listChannelThreads(db, channelId, { now = Date.now(), limit = 200 } = {}) {
  ensureChannelNotifyColumns(db);
  const id = str(channelId);
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
  if (!ch) throw fail(404, 'CHANNEL_NOT_FOUND', `Канал ${id} не найден`);
  const max = clampInt(limit, 1, 500, 200);
  const meInfo = getMeInfo(db); const meId = str(meInfo.me_id); const meUsername = str(meInfo.user?.username);
  const rows = db.prepare('SELECT * FROM threads WHERE channel_id = ? ORDER BY last_post_at DESC, id DESC LIMIT ?').all(id, max);
  const rules = listMuteRules(db);
  const items = rows.map((t) => {
    const decision = rules.length ? replay(rules, { threadId: t.id, channelId: t.channel_id, userId: t.author_id }, { now }) : { hidden: false, reason: 'no_rules', candidates: [] };
    return inboxItem(db, t, decision, getTriage(db, t.id), meId, false, meUsername, now);
  });
  return { channel: { id: ch.id, name: str(ch.name), display_name: resolveChannelDisplay(db, ch, meId) || str(ch.name) }, items, total: items.length };
}

function loadThreadPosts(db, threadId, maxRows, beforeSeq = null) {
  const cols = `p.seq, p.id, p.thread_id, p.channel_id, p.user_id, p.create_at, p.update_at, p.message, p.type, p.props_json, p.file_ids_json, p.is_burst, p.burst_id, COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), NULLIF(TRIM(u.display_name), ''), NULLIF(TRIM(u.nickname), ''), u.username, p.user_id) AS author_name`;
  const cond = beforeSeq != null ? 'AND p.seq < ?' : '';
  const args = beforeSeq != null ? [threadId, num(beforeSeq), maxRows] : [threadId, maxRows];
  return db.prepare(`SELECT ${cols} FROM posts p LEFT JOIN users u ON u.id = p.user_id WHERE p.thread_id = ? ${cond} ORDER BY p.create_at DESC, p.seq DESC LIMIT ?`).all(...args).reverse();
}

export function threadView(db, threadId, { now = Date.now(), expandBursts = false, limit = 200, beforeSeq = null } = {}) {
  ensureChannelNotifyColumns(db);
  const t = db.prepare('SELECT * FROM threads WHERE id = ?').get(str(threadId));
  if (!t) return null;
  const meInfo = getMeInfo(db); const meId = str(meInfo.me_id); const meUsername = str(meInfo.user?.username);
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(t.channel_id);
  const totalPosts = num(db.prepare('SELECT COUNT(*) AS c FROM posts WHERE thread_id = ?').get(t.id)?.c);
  const minSeq = db.prepare('SELECT MIN(seq) AS s FROM posts WHERE thread_id = ?').get(t.id)?.s ?? null;
  const maxRows = limit > 0 ? clampInt(limit, 1, 1000, 200) : 100000;
  const posts = loadThreadPosts(db, t.id, maxRows, beforeSeq);
  const replyMetaIndex = buildReplyMetaIndex(posts, { usersById: new Map(posts.map((p) => [str(p.user_id), { display_name: str(p.author_name) }])) });
  const oldestSeq = posts.length ? num(posts[0].seq) : null;
  const decision = decide(db, { threadId: t.id, channelId: t.channel_id, userId: t.author_id }, { now });
  const existingPassport = getPassport(db, t.id);
  const triage = getTriage(db, t.id);
  const lastUid = posts.length ? str(posts[posts.length - 1].user_id) : '';
  const lastIsMe = Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId)));
  const needsReply = evaluateNeedsReply(db, t, channel, { meId, meUsername, triage, passport: existingPassport, lastUid, now });
  const cleanChannel = cleanLabel(resolveChannelDisplay(db, channel, meId, cleanLabel(str(posts[0]?.author_name)))) || (str(channel?.type) === 'D' ? 'Личные сообщения' : 'Канал');
  const passport = buildAutoPassport(db, t, channel, posts, {
    meId, meLabel: userDisplayName(meInfo.user), replyEval: needsReply, triage, existing: existingPassport, channelDisplay: cleanChannel,
  });
  return {
    thread: mapThread(t),
    channel: channel ? { id: channel.id, type: channel.type, name: str(channel.type) === 'D' ? cleanChannel : channel.name, resolved_display_name: cleanChannel, notify_enabled: num(channel.notify_enabled, 1), sound_enabled: num(channel.sound_enabled, 0), is_alert: num(channel.is_alert, 0) } : null,
    passport, triage, decision, needs_reply: needsReply, last_is_me: lastIsMe,
    items: collapsePosts(posts, expandBursts, meId, replyMetaIndex), posts_count: totalPosts, window_count: posts.length,
    oldest_seq: oldestSeq, has_more_before: oldestSeq !== null && minSeq !== null && oldestSeq > minSeq,
    me_user_id: meId, bursts: totalPosts <= 400 ? burstSummaries(db, t.id) : [],
  };
}

export function explainThread(db, threadId, { now = Date.now() } = {}) {
  const view = threadView(db, threadId, { now });
  if (!view) return null;
  const notifications = db.prepare('SELECT * FROM notification_events WHERE thread_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(str(threadId)).map(mapEvent);
  const audit = db.prepare('SELECT * FROM rule_audit_log ORDER BY created_at DESC, rowid DESC LIMIT 20').all()
    .map((r) => ({ id: r.id, action: r.action, rule_id: r.rule_id, before: parseJson(r.before_json, null), after: parseJson(r.after_json, null), actor: r.actor, created_at: num(r.created_at), undone: num(r.undone) }));
  const notificationDecision = decideNotification(db, {
    threadId: view.thread.id, channelId: view.thread.channel_id, userId: view.thread.author_id, isMentioned: num(view.thread.mentions_count) > 0,
  }, { now });
  return {
    thread_id: view.thread.id, why_hidden: view.decision.reason, decision: view.decision,
    notification_decision: notificationDecision, matched_rules: view.decision.candidates,
    all_rules: listMuteRules(db), bursts: view.bursts, notifications, rule_audit: audit,
    title: { value: str(view.passport && view.passport.title) || view.thread.title,
      source: view.passport ? view.passport.title_source : 'auto', locked: view.passport ? view.passport.title_locked : 0 },
    triage: view.triage,
  };
}
