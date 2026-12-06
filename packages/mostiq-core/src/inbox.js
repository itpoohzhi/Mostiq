// Inbox / просмотр треда / explain / visited-история / профиль me.
import { dropUnclosedMarkers } from './notification-dto.js';
import { decide, listMuteRules, replay } from './anti-noise.js';
import { burstSummaries } from './bursts.js';
import { listChannelsWithTree, matchChannelTeam, teamThreadJoin } from './channel-tree.js';
import { queryRepliedThreadRows } from './channel-feed.js';
import { queryCrtThreadRows, syncCrtFollow } from './crt-projection.js';
import { formatThreadSubject } from './thread-subject.js';
import { getReactionsByPostIds } from './reactions-store.js';
import { mergeThreadEffectiveNotify } from './thread-notify-overrides.js';
import { readMeUserId, resolveSelf } from './identity.js';
import { getPassport } from './passport.js';
import { buildAutoPassport, hasUsersTable, resolveChannelDisplay } from './passport-auto.js';
import { enrichReplyMeta, extractWebhookMeta, resolvePostActor, resolvePostRootId } from './reply-meta.js';
import { groupConsecutiveBotPosts, collapseDuplicateBotThreads, dedupeInboxRows } from './inbox-grouping.js';
import { evaluateNeedsReply } from './reply-policy.js';
import { buildConsistentReplyDtoFields, queryMentionsKeyset, queryNeedsReplyRows, queryPinnedKeyset } from './inbox-query.js';
import { loadThreadWindow, resolveInboxFocusPostId } from './thread-window.js';
import { getTriage } from './triage.js';
import { decideNotification, ensureChannelNotifyColumns, mapEvent } from './notifications.js';
import { findAlertMask, getAppSetting, getNotificationSettings } from './notification-settings.js';
import { userDisplayName } from './normalize.js';
import { str, num, parseJson, preview, clampInt, fail } from './util.js';
import { markVisited, listVisited, clearVisited } from './visited.js';
import { RAW_DM_RE, RAW_MM_ID_RE, authorFields } from './author-label.js';
import { threadsFilterSql } from './threads-filter.js';
import { dmLastPost, isDmChannel, threadIdentityFields, usableLabel, withDmChannelUnread } from './thread-identity.js';
const cleanLabel = (v) => { const s = str(v).trim(); return s && !RAW_DM_RE.test(s) && !RAW_MM_ID_RE.test(s) ? s : ''; };
const displayChannel = (ch) => isDmChannel(ch) ? { ...ch, display_name: usableLabel(ch?.display_name), resolved_display_name: usableLabel(ch?.resolved_display_name) } : ch;
export const listSearchVisited = (db, { limit = 100 } = {}) => listVisited(db, { limit });
export function markSearchVisited(db, body = {}, { now = Date.now() } = {}) {
  const threadId = str(body.thread_id ?? body.threadId ?? body.post_id ?? body.postId ?? body.id);
  if (!threadId) throw fail(400, 'THREAD_ID_REQUIRED', 'Обязателен thread_id');
  const query = str(body.query ?? body.last_query ?? body.q);
  const targetType = body.target_type === 'post' ? 'post' : 'thread';
  const targetId = str(body.target_id, threadId);
  const row = markVisited(db, { target_type: targetType, target_id: targetId, thread_id: threadId, last_query: query, now });
  return { visited: true, ...row, query: row.last_query };
}
export const clearSearchVisited = (db, threadId = '') => { const id = str(threadId); return { ok: true, ...clearVisited(db, id ? { target_type: 'thread', target_id: id } : {}), thread_id: id || null }; };
export function enrichSearchResult(db, result, { useLlm = false } = {}) {
  const visitedSet = new Set(listSearchVisited(db, { limit: 500 }).map((v) => v.thread_id));
  const mapEntry = (item) => {
    const tid = str(item.thread_id || item.threadId || item.id);
    const passport = tid ? getPassport(db, tid) : null;
    const llmStatus = item.llm_status ?? (passport && (passport.title_source === 'llm' || str(passport.summary)) ? 'enriched' : (useLlm ? 'pending' : 'none'));
    return { ...item, visited: item.visited !== undefined ? Boolean(item.visited) : visitedSet.has(tid), llm_status: llmStatus };
  };
  if (Array.isArray(result)) return result.map(mapEntry);
  if (Array.isArray(result?.groups)) { const groups = result.groups.map(mapEntry); return { ...result, groups, items: Array.isArray(result.items) ? result.items.map(mapEntry) : groups }; }
  if (Array.isArray(result?.items)) return { ...result, items: result.items.map(mapEntry) };
  if (Array.isArray(result?.results)) return { ...result, results: result.results.map(mapEntry) };
  return result;
}
export function getMeInfo(db) {
  const meId = str(readMeUserId(db));
  const user = meId ? db.prepare('SELECT * FROM users WHERE id = ?').get(meId) : db.prepare("SELECT * FROM users WHERE id = 'me'").get();
  const mmUser = !user ? getAppSetting(db, 'mm_user', null) : null;
  const src = user || (mmUser && typeof mmUser === 'object' ? mmUser : null);
  return { me_id: meId || (src ? str(src.id) : null), user: src ? { id: str(src.id), username: str(src.username), display_name: userDisplayName(src), first_name: str(src.first_name), last_name: str(src.last_name), nickname: str(src.nickname), email: str(src.email) } : null };
}
export const mapThread = (t) => ({
  id: t.id, channel_id: t.channel_id, root_post_id: t.root_post_id, author_id: t.author_id,
  title: str(t.title), reply_count: num(t.reply_count), participants: parseJson(t.participants_json, []),
  first_post_at: num(t.first_post_at), last_post_at: num(t.last_post_at),
  unread_count: num(t.unread_count), mentions_count: num(t.mentions_count), is_following: num(t.is_following),
});
export function mapPost(p, meId = '', replyMetaByPostId = null, reactionsByPostId = null) {
  const q = replyMetaByPostId?.get(p.id) || {}, props = parseJson(p.props_json, {}), webhook = extractWebhookMeta(p);
  const hasWebhook = Boolean(webhook.from_webhook || webhook.is_bot || webhook.override_username || webhook.override_icon_url || webhook.attachments.length > 0);
  return {
    seq: num(p.seq), id: p.id, thread_id: p.thread_id, channel_id: p.channel_id, user_id: str(p.user_id),
    root_id: resolvePostRootId(p), is_me: resolveSelf(p, meId), ...authorFields(p), author: resolvePostActor(p, authorFields(p).author),
    create_at: num(p.create_at), update_at: num(p.update_at), message: str(p.message), type: str(p.type),
    props, file_ids: parseJson(p.file_ids_json, []), is_burst: num(p.is_burst), burst_id: p.burst_id || null,
    reactions: reactionsByPostId?.get(p.id) || [], ...(hasWebhook ? { webhook } : {}),
    ...(num(p.collapsed_count) > 1 ? { collapsed_count: num(p.collapsed_count), collapsed_ids: p.collapsed_ids, collapsed_last_ts: num(p.collapsed_last_ts) } : {}),
    reply_to_post_id: str(q.reply_to_post_id), reply_to_author: str(q.reply_to_author),
    reply_to_excerpt: str(q.reply_to_excerpt), reply_to_missing: Boolean(q.reply_to_missing),
  };
}
export function collapsePosts(posts, expandBursts = false, meId = '', replyMetaIndex = null, focusBurstId = null, reactionsByPostId = null) {
  const items = [];
  for (const p of posts) {
    const last = items[items.length - 1];
    if (p.burst_id && last && last.type === 'burst' && last.burst_id === p.burst_id) {
      last.count += 1;
      last.last_at = num(p.create_at);
      last.all_posts.push(mapPost(p, meId, replyMetaIndex, reactionsByPostId));
      continue;
    }
    if (p.burst_id) {
      items.push({
        type: 'burst', burst_id: p.burst_id, user_id: p.user_id, count: 1,
        first_at: num(p.create_at), last_at: num(p.create_at), preview: dropUnclosedMarkers(preview(p.message, 120)),
        expandable: true, all_posts: [mapPost(p, meId, replyMetaIndex, reactionsByPostId)],
      });
    } else items.push({ type: 'post', post: mapPost(p, meId, replyMetaIndex, reactionsByPostId) });
  }
  return items.map(({ all_posts, ...rest }) => {
    if (!all_posts) return rest;
    const isExpanded = Boolean(expandBursts || (focusBurstId && rest.burst_id === focusBurstId));
    return { ...rest, expanded: isExpanded, posts: isExpanded ? all_posts : [all_posts[0]] };
  });
}
function effectiveNotify(ch, decision, cfg) {
  const channel_notify_enabled = ch ? num(ch.notify_enabled, 1) : 1, channel_sound_enabled = ch ? num(ch.sound_enabled, 0) : 0, channel_is_alert = ch ? num(ch.is_alert, 0) : 0;
  const isAlert = Boolean(channel_is_alert || (cfg.alert_mask_enabled && findAlertMask(ch, cfg.alert_masks)));
  const notify_enabled = !decision.hidden && channel_notify_enabled !== 0 ? 1 : 0;
  const sound_enabled = notify_enabled && (channel_sound_enabled === 1 || (isAlert && cfg.alert_sound_default)) ? 1 : 0;
  return { channel_notify_enabled, channel_sound_enabled, channel_is_alert, notify_enabled, sound_enabled, is_alert: isAlert ? 1 : 0 };
}
function inboxItem(db, t, decision, triage, { meId = '', includeBursts = false, meUsername = '', now = Date.now(), mode = 'all', notifySettings = null } = {}) {
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(t.channel_id);
  const passport = getPassport(db, t.id);
  const first = db.prepare('SELECT message, props_json, type, user_id FROM posts WHERE thread_id = ? ORDER BY create_at ASC, seq ASC LIMIT 1').get(t.id);
  const last = db.prepare('SELECT message, user_id FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(t.id);
  const author = hasUsersTable(db) ? db.prepare('SELECT * FROM users WHERE id = ?').get(t.author_id) : null;
  const authorLabel = resolvePostActor(first, userDisplayName(author)), webhook = extractWebhookMeta(first);
  const isDm = isDmChannel(channel, t.channel_id);
  // ЛС: preview и needs_reply считаются по последнему сообщению всего диалога, а не одного треда.
  const lastRow = (isDm && dmLastPost(db, t.channel_id)) || last;
  const lastUid = lastRow ? str(lastRow.user_id) : '';
  const channelLabel = usableLabel(resolveChannelDisplay(db, displayChannel(channel), meId, t.author_id !== 'me' && t.author_id !== meId ? usableLabel(authorLabel) : '')) || (isDm ? 'Личные сообщения' : 'Канал');
  const replyEval = evaluateNeedsReply(db, t, channel, { meId, meUsername, triage, passport, lastUid, now });
  const focusPostId = resolveInboxFocusPostId(db, t, { mode, meId, meUsername });
  const lastIsMe = Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId)));
  const replyDto = buildConsistentReplyDtoFields(replyEval, triage, passport, { lastIsMe });
  const ident = threadIdentityFields(db, { t, channel, meId, passport, first, last: lastRow, channelLabel });
  const rawTitle = passport?.title_locked ? ident.title : dropUnclosedMarkers(ident.title);
  ident.title = passport?.title_locked ? ident.title : rawTitle; ident.preview = dropUnclosedMarkers(ident.preview); ident.first_preview = dropUnclosedMarkers(ident.first_preview);
  return {
    thread_id: t.id, channel_id: t.channel_id, channel_name: channelLabel,
    ...mergeThreadEffectiveNotify(db, t.id, effectiveNotify(channel, decision, notifySettings || getNotificationSettings(db))),
    ...ident, resolved_display_name: channelLabel,
    subject: dropUnclosedMarkers(formatThreadSubject(rawTitle, { maxLen: 96, fallback: isDm ? 'Личный диалог' : 'Тред без заголовка' })),
    title_source: passport ? passport.title_source : 'auto', title_locked: passport ? passport.title_locked : 0,
    ...replyDto, reply_revision: num(triage.reply_revision ?? t.revision, 0),
    snooze_until: triage.snooze_until, pinned: triage.pinned,
    reply_count: num(t.reply_count), unread_count: num(t.unread_count), mentions_count: num(t.mentions_count), team_id: str(channel?.team_id),
    participants: [], first_post_at: num(t.first_post_at), last_post_at: num(t.last_post_at), last_reply_at: num(t.last_reply_at),
    last_user_id: lastUid, last_is_me: lastIsMe,
    focus_post_id: focusPostId, target_message_id: focusPostId,
    bursts: includeBursts ? burstSummaries(db, t.id) : [],
    hidden: decision.hidden, decision,
  };
}
function queryTabCandidates(db, tab, meId, meUsername, scanLimit) {
  if (tab === 'pinned') return queryPinnedKeyset(db, { limit: scanLimit });
  if (tab === 'mentions') return queryMentionsKeyset(db, { meId, meUsername, limit: scanLimit });
  if (tab === 'needs_reply') return queryNeedsReplyRows(db, { meId, meUsername, limit: scanLimit });
  return db.prepare('SELECT * FROM threads ORDER BY last_post_at DESC, id DESC LIMIT ?').all(scanLimit);
}
const NO_RULES = () => ({ hidden: false, reason: 'no_rules', candidates: [] });
const decideRow = (rules, t, now) => (rules.length ? replay(rules, { threadId: t.id, channelId: t.channel_id, userId: t.author_id }, { now }) : NO_RULES());
const threadVisible = (decision, triage, { includeHidden, includeDone, now }) => !(decision.hidden && !includeHidden)
  && (includeDone || (!['done', 'archived'].includes(triage.status) && !(triage.status === 'snoozed' && triage.snooze_until > now)));
// REQ-07: keyset-курсор (last_post_at, id) без потолка scanLimit=max*4; батчи до заполнения max+offset.
function collectThreadsRows(db, rules, opts, need) {
  const picked = [], tj = teamThreadJoin(db, opts.teamId, 't'), extra = threadsFilterSql(opts.tab, opts.crtTab), trJoin = opts.crtTab === 'favorites' ? ' LEFT JOIN triage_state tr ON tr.thread_id = t.id' : '';
  let cursor = null; const tail = ' ORDER BY t.last_post_at DESC, t.id DESC LIMIT ?';
  const head = db.prepare(`SELECT t.* FROM threads t${tj.joinSql}${trJoin} WHERE 1 = 1${tj.whereSql}${extra}${tail}`);
  const keyset = db.prepare(`SELECT t.* FROM threads t${tj.joinSql}${trJoin} WHERE 1 = 1${tj.whereSql}${extra} AND (t.last_post_at < ? OR (t.last_post_at = ? AND t.id < ?))${tail}`);
  for (;;) {
    const batch = cursor ? keyset.all(...tj.args, cursor.ts, cursor.ts, cursor.id, 200) : head.all(...tj.args, 200);
    if (!batch.length) break;
    for (const t of batch) {
      const decision = decideRow(rules, t, opts.now), triage = getTriage(db, t.id);
      if (threadVisible(decision, triage, opts)) picked.push({ t, decision, triage });
      if (picked.length >= need) return picked;
    }
    const last = batch[batch.length - 1]; cursor = { ts: num(last.last_post_at), id: last.id };
    if (batch.length < 200) break;
  }
  return picked;
}
// REQ-11: CRT (только треды с ответами) или all_threads (включая сообщения без ответов).
function buildThreadsInbox(db, { tab = 'threads', crtTab = 'all', now, max, offset, includeHidden, includeDone, meId, meUsername, includeBursts, notifySettings, teamId = '', source = '' }) {
  const rules = listMuteRules(db), tj = teamThreadJoin(db, teamId, 't');
  const hasCrt = tab === 'threads' && source !== 'local' && Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mm_crt_threads'").get()) && Boolean(db.prepare('SELECT 1 FROM mm_crt_threads LIMIT 1').get());
  const filtered = !includeHidden || !includeDone; let total, page, hasMore;
  if (hasCrt) {
    const allCrt = queryCrtThreadRows(db, { tab: crtTab }).filter((t) => matchChannelTeam(db, t.channel_id, teamId)).map((t) => ({ ...t, unread_count: t.unread, mentions_count: t.unread_mentions }));
    total = allCrt.length;
    const mapped = allCrt.map((t) => ({ t, decision: decideRow(rules, t, now), triage: getTriage(db, t.id) })).filter((r) => !filtered || threadVisible(r.decision, r.triage, { includeHidden, includeDone, now }));
    page = mapped.slice(offset, offset + max); hasMore = offset + page.length < mapped.length;
  } else {
    const extra = threadsFilterSql(tab, crtTab), trJoin = crtTab === 'favorites' ? ' LEFT JOIN triage_state tr ON tr.thread_id = t.id' : '';
    total = num(db.prepare(`SELECT COUNT(*) AS c FROM threads t${tj.joinSql}${trJoin} WHERE 1 = 1${tj.whereSql}${extra}`).get(...tj.args)?.c);
    const picked = filtered ? collectThreadsRows(db, rules, { tab, crtTab, now, includeHidden, includeDone, teamId }, offset + max + 1) : db.prepare(`SELECT t.* FROM threads t${tj.joinSql}${trJoin} WHERE 1 = 1${tj.whereSql}${extra} ORDER BY t.last_post_at DESC, t.id DESC LIMIT ? OFFSET ?`).all(...tj.args, max, offset).map((t) => ({ t, decision: decideRow(rules, t, now), triage: getTriage(db, t.id) }));
    page = filtered ? picked.slice(offset, offset + max) : picked;
    hasMore = filtered ? picked.length > offset + page.length : offset + page.length < total;
  }
  const rowsPage = hasCrt ? page : withDmChannelUnread(db, page);
  const items = dedupeInboxRows(collapseDuplicateBotThreads(rowsPage.map(({ t, decision, triage }) => inboxItem(db, t, decision, triage, { meId, includeBursts, meUsername, now, mode: tab, notifySettings }))), { meId });
  return { items, total, has_more: hasMore, offset, counters: { hidden: 0, snoozed: 0, done: 0 }, include_hidden: !!includeHidden, me_user_id: meId, generated_at: now, crt_fallback_local: tab === 'threads' && !hasCrt, crt_source: hasCrt ? 'mm_crt_threads' : (tab === 'all_threads' ? 'all_threads' : (source === 'local' ? 'local' : 'local_fallback')) };
}
export function buildInbox(db, { now = Date.now(), includeHidden = false, includeDone = false, tab = 'all', crtTab = 'all', limit = 50, offset = 0, teamId = '', source = '' } = {}) {
  ensureChannelNotifyColumns(db);
  const max = clampInt(limit, 1, 500, 50), notifySettings = getNotificationSettings(db), tf = str(teamId).trim();
  const meInfo = getMeInfo(db); const meId = str(meInfo.me_id); const meUsername = str(meInfo.user?.username);
  const includeBursts = num(db.prepare('SELECT COUNT(*) AS c FROM threads').get()?.c) <= 500;
  if (tab === 'threads' || tab === 'all_threads') return buildThreadsInbox(db, { tab, crtTab, now, max, offset: clampInt(offset, 0, Number.MAX_SAFE_INTEGER, 0), meId, meUsername, includeHidden: includeHidden !== false, includeDone: includeDone !== false, includeBursts, notifySettings, teamId: tf, source: str(source) });
  const rows = queryTabCandidates(db, tab, meId, meUsername, tf ? max * 8 : max * 4), rules = listMuteRules(db);
  const items = [], counters = { hidden: 0, snoozed: 0, done: 0 };
  for (const t of rows) {
    if (tf && !matchChannelTeam(db, t.channel_id, tf)) continue;
    const decision = decideRow(rules, t, now), triage = getTriage(db, t.id);
    if (decision.hidden) { counters.hidden += 1; if (!includeHidden && tab !== 'muted') continue; }
    if (tab === 'muted' && !decision.hidden) continue;
    if (tab === 'pinned' && !triage.pinned) continue;
    if (tab === 'unread' && num(t.unread_count) <= 0) continue;
    if (['done', 'archived'].includes(triage.status)) { counters.done += 1; if (!includeDone) continue; }
    if (triage.status === 'snoozed' && triage.snooze_until > now) { counters.snoozed += 1; if (!includeDone) continue; }
    const item = inboxItem(db, t, decision, triage, { meId, includeBursts, meUsername, now, mode: tab, notifySettings });
    if (tab === 'needs_reply' && !item.needs_reply) continue;
    items.push(item);
    if (items.length >= max) break;
  }
  const collapsed = dedupeInboxRows(collapseDuplicateBotThreads(items), { meId });
  return { items: collapsed, total: collapsed.length, counters, include_hidden: !!includeHidden, me_user_id: meId, generated_at: now };
}
export const listChannels = (db, { limit = 500, teamId = '' } = {}) => listChannelsWithTree(db, { limit, teamId });
export function setThreadFollowing(db, threadId, following) {
  const id = str(threadId), flag = following ? 1 : 0, now = Date.now();
  const result = db.prepare('UPDATE threads SET is_following = ?, explicit_follow = ?, explicit_unfollow = ?, updated_at = MAX(updated_at, ?) WHERE id = ?').run(flag, flag, 1 - flag, now, id);
  syncCrtFollow(db, id, flag, now);
  return { thread_id: id, is_following: flag, updated: num(result.changes) > 0 };
}

export function listChannelThreads(db, channelId, { now = Date.now(), limit = 200 } = {}) {
  ensureChannelNotifyColumns(db);
  const id = str(channelId), ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
  if (!ch) throw fail(404, 'CHANNEL_NOT_FOUND', `Канал ${id} не найден`);
  const max = clampInt(limit, 1, 500, 200), rules = listMuteRules(db), notifySettings = getNotificationSettings(db);
  const meInfo = getMeInfo(db); const meId = str(meInfo.me_id); const meUsername = str(meInfo.user?.username);
  const rows = queryRepliedThreadRows(db, { channelId: id, limit: max });
  const items = dedupeInboxRows(rows.map((t) => inboxItem(db, t, decideRow(rules, t, now), getTriage(db, t.id), { meId, meUsername, now, notifySettings })), { meId });
  return { channel: { id: ch.id, name: str(ch.name), display_name: resolveChannelDisplay(db, displayChannel(ch), meId) || str(ch.name) }, items, total: items.length };
}

export function threadView(db, threadId, { now = Date.now(), expandBursts = false, limit = 200, beforeSeq = null, afterSeq = null, aroundSeq = null, focusPostId = '' } = {}) {
  ensureChannelNotifyColumns(db);
  const t = db.prepare('SELECT * FROM threads WHERE id = ?').get(str(threadId));
  if (!t) return null;
  const meInfo = getMeInfo(db), meId = str(meInfo.me_id), meUsername = str(meInfo.user?.username);
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(t.channel_id);
  const rootPost = db.prepare('SELECT * FROM posts WHERE id = ?').get(t.root_post_id || t.id);
  const win = loadThreadWindow(db, t.id, { limit, beforeSeq, afterSeq, aroundSeq, focusPostId }), posts = win.posts;
  const replyMetaIndex = enrichReplyMeta(db, posts, { usersById: new Map(posts.map((p) => [str(p.user_id), { display_name: str(p.author_name) }])), includeRootFallback: true });
  const reactionsByPostId = getReactionsByPostIds(db, posts.map((p) => p.id), meId);
  const decision = decide(db, { threadId: t.id, channelId: t.channel_id, userId: t.author_id }, { now }), existingPassport = getPassport(db, t.id), triage = getTriage(db, t.id);
  const lastUid = win.tailPost ? str(win.tailPost.user_id) : '', lastIsMe = Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId)));
  const needsReply = evaluateNeedsReply(db, t, channel, { meId, meUsername, triage, passport: existingPassport, lastUid, now });
  const fallbackPeer = posts.find((p) => p.user_id !== 'me' && p.user_id !== meId && usableLabel(p.author_name));
  const cleanChannel = usableLabel(resolveChannelDisplay(db, displayChannel(channel), meId, usableLabel(fallbackPeer?.author_name))) || (str(channel?.type) === 'D' ? 'Личные сообщения' : 'Канал');
  const passport = buildAutoPassport(db, t, channel, posts, { rootPost, tailPost: win.tailPost ? db.prepare('SELECT * FROM posts WHERE id = ?').get(win.tailPost.id) : null, meId, meLabel: userDisplayName(meInfo.user), replyEval: needsReply, triage, existing: existingPassport, channelDisplay: cleanChannel });
  return {
    thread: { ...mapThread(t), subject: passport.subject, root_text: passport.root_text, locked: num(passport.title_locked, 0) },
    channel: channel ? { id: channel.id, type: channel.type, name: str(channel.type) === 'D' ? cleanChannel : channel.name, resolved_display_name: cleanChannel, ...mergeThreadEffectiveNotify(db, t.id, { notify_enabled: num(channel.notify_enabled, 1), sound_enabled: num(channel.sound_enabled, 0), is_alert: num(channel.is_alert, 0) }) } : null,
    passport: { ...passport, locked: num(passport.title_locked, 0) }, triage, decision, needs_reply: needsReply, last_is_me: lastIsMe,
    items: collapsePosts(groupConsecutiveBotPosts(posts, { currentUser: meUsername, insideThread: true }), expandBursts, meId, replyMetaIndex, win.focusBurstId, reactionsByPostId),
    posts_count: win.totalPosts, window_count: posts.length, oldest_seq: win.oldestSeq, newest_seq: win.newestSeq,
    has_more_before: win.hasMoreBefore, has_more_after: win.hasMoreAfter, focus_post_id: win.focusPostId, focus_found: win.focusFound,
    partial_window: win.partialWindow, sync_incomplete: win.syncIncomplete, me_user_id: meId, bursts: win.totalPosts <= 400 ? burstSummaries(db, t.id) : [],
  };
}

export function explainThread(db, threadId, { now = Date.now() } = {}) {
  const view = threadView(db, threadId, { now });
  if (!view) return null;
  const notifications = db.prepare('SELECT * FROM notification_events WHERE thread_id = ? ORDER BY created_at DESC LIMIT 20').all(str(threadId)).map(mapEvent);
  const audit = db.prepare('SELECT * FROM rule_audit_log ORDER BY created_at DESC, rowid DESC LIMIT 20').all().map((r) => ({
    id: r.id, action: r.action, rule_id: r.rule_id, before: parseJson(r.before_json, null), after: parseJson(r.after_json, null), actor: r.actor, created_at: num(r.created_at), undone: num(r.undone),
  }));
  const notificationDecision = decideNotification(db, { threadId: view.thread.id, channelId: view.thread.channel_id, userId: view.thread.author_id, isMentioned: num(view.thread.mentions_count) > 0 }, { now });
  return {
    thread_id: view.thread.id, why_hidden: view.decision.reason, decision: view.decision, notification_decision: notificationDecision,
    matched_rules: view.decision.candidates, all_rules: listMuteRules(db), bursts: view.bursts, notifications, rule_audit: audit,
    title: { value: str(view.passport && view.passport.title) || view.thread.title, source: view.passport ? view.passport.title_source : 'auto', locked: view.passport ? view.passport.title_locked : 0 },
    triage: view.triage,
  };
}
