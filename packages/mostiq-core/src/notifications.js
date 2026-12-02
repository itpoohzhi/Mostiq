// Уведомления: строгий приоритет @me -> 4-уровневый mute -> notify_enabled -> alert -> silent toast.
import { decide } from './anti-noise.js';
import { getMeta, setMeta } from './db.js';
import { userDisplayName } from './normalize.js';
import { buildNotificationDto } from './notification-dto.js';
import { setTriage } from './triage.js';
import { newId, str, num, lower, jsonText, parseJson, clampInt, fail } from './util.js';
import { ensureChannelNotifyColumns, getNotificationSettings, findAlertMask } from './notification-settings.js';
export { DEFAULT_NOTIFICATION_SETTINGS, ensureChannelNotifyColumns, getAppSetting, setAppSetting, getNotificationSettings, updateNotificationSettings, matchMask, detectAlertChannels, updateChannelNotifications } from './notification-settings.js';
export { buildNotificationDto };

export const DEBOUNCE_WINDOW_MS = 1500;
export const NOTIFICATION_ACTIONS = ['open', 'dismiss', 'snooze'];

function isAlnum(ch) {
  return !!ch && ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9'));
}

function isTokenChar(ch) {
  return isAlnum(ch) || ch === '_' || ch === '.' || ch === '-';
}

export function isTextMention(text, username) {
  const hay = lower(text);
  const needle = `@${lower(username)}`;
  if (!hay || needle === '@') return false;
  let pos = 0;
  while (pos < hay.length) {
    const idx = hay.indexOf(needle, pos);
    if (idx === -1) return false;
    const before = idx > 0 ? hay[idx - 1] : '';
    const afterIdx = idx + needle.length;
    const after = afterIdx < hay.length ? hay[afterIdx] : '';
    const nextAfter = afterIdx + 1 < hay.length ? hay[afterIdx + 1] : '';
    const afterBlocks = isAlnum(after) || (isTokenChar(after) && isAlnum(nextAfter));
    if (!isTokenChar(before) && !afterBlocks) return true;
    pos = afterIdx;
  }
  return false;
}

function resolveMentioned(db, input) {
  if (input.isMentioned === true || input.kind === 'mention') return true;
  const meId = str(input.meId || getMeta(db, 'me_user_id'));
  const meRow = meId ? db.prepare('SELECT username FROM users WHERE id = ?').get(meId) : null;
  const msg = str(input.message || input.payload?.message);
  if (!msg) return false;
  return meRow?.username ? isTextMention(msg, meRow.username) : isTextMention(msg, 'me');
}

function buildDecisionResult(base, { shouldNotify, playSound, reason, priorityStep, steps, now, defaultSilent }) {
  return {
    ...base, shouldNotify, playSound, hidden: !shouldNotify,
    default_silent: Boolean(defaultSilent), toast_silent: Boolean(defaultSilent),
    reason, priority_step: priorityStep, mention_override: reason === 'mention_override', steps, evaluated_at: now,
  };
}

export function decideNotification(db, input = {}, { now = Date.now() } = {}) {
  ensureChannelNotifyColumns(db);
  const settings = getNotificationSettings(db);
  const ctx = { threadId: str(input.threadId), channelId: str(input.channelId), userId: str(input.userId), kind: str(input.kind, 'reply') };
  const channel = ctx.channelId ? db.prepare('SELECT * FROM channels WHERE id = ?').get(ctx.channelId) : null;
  const isMentioned = resolveMentioned(db, input);
  const mute = decide(db, ctx, { now });
  const notifyDisabled = Boolean(channel && num(channel.notify_enabled, 1) === 0);
  const alertMask = settings.alert_mask_enabled ? findAlertMask(channel, settings.alert_masks) : null;
  const isAlert = Boolean(channel && (num(channel.is_alert, 0) === 1 || alertMask));
  const soundCol = Boolean(channel && num(channel.sound_enabled, 0) === 1);
  const base = {
    is_mentioned: isMentioned, alert_matched: isAlert, alert_mask: alertMask, mute, settings,
    channel: channel ? { id: channel.id, name: str(channel.name), notify_enabled: num(channel.notify_enabled, 1), sound_enabled: num(channel.sound_enabled, 0), is_alert: num(channel.is_alert, 0) } : null,
  };
  const steps = [{ step: 0, name: 'mention_override', matched: isMentioned && settings.mention_override }];
  if (isMentioned && settings.mention_override) return buildDecisionResult(base, { shouldNotify: true, playSound: Boolean(settings.mention_sound_enabled), reason: 'mention_override', priorityStep: 0, steps, now, defaultSilent: false });
  steps.push({ step: 1, name: 'anti_noise_mute', matched: Boolean(mute.hidden && mute.winner), scope: mute.winner?.scope || null, rule_id: mute.winner?.rule_id || null });
  if (mute.hidden && mute.winner) return buildDecisionResult(base, { shouldNotify: false, playSound: false, reason: `muted:${mute.winner.scope}`, priorityStep: 1, steps, now, defaultSilent: true });
  steps.push({ step: 2, name: 'channel_notify_disabled', matched: notifyDisabled });
  if (notifyDisabled) return buildDecisionResult(base, { shouldNotify: false, playSound: false, reason: 'channel_notify_disabled', priorityStep: 2, steps, now, defaultSilent: true });
  steps.push({ step: 3, name: 'alert_channel', matched: isAlert, mask: alertMask });
  if (isAlert) return buildDecisionResult(base, { shouldNotify: true, playSound: Boolean(soundCol || settings.alert_sound_default), reason: 'alert_channel', priorityStep: 3, steps, now, defaultSilent: false });
  steps.push({ step: 4, name: 'default_silent', matched: true });
  return buildDecisionResult(base, { shouldNotify: true, playSound: soundCol, reason: 'default_silent', priorityStep: 4, steps, now, defaultSilent: Boolean(settings.default_silent) });
}

export function debounceKey({ threadId, channelId, kind }) {
  return [str(kind), str(channelId), str(threadId)].join('|');
}

export function mapEvent(row) {
  const payload = parseJson(row.payload_json, {});
  const dto = payload.schema_version === 'notification/v1'
    ? payload
    : buildNotificationDto({ ...payload, id: row.id, thread_id: row.thread_id, channel_id: row.channel_id, kind: row.kind, play_sound: num(row.sound) === 1, created_at: num(row.created_at) });
  return {
    id: row.id, thread_id: row.thread_id, channel_id: row.channel_id, post_id: row.post_id,
    user_id: row.user_id, kind: row.kind, payload: { ...payload, ...dto },
    sound: num(row.sound), suppressed: num(row.suppressed), decision: parseJson(row.decision_json, null),
    debounce_key: str(row.debounce_key), created_at: num(row.created_at), acted_at: num(row.acted_at), action: str(row.action),
    schema_version: dto.schema_version, title: dto.title, body: dto.body,
    channel_name: dto.channel_name, thread_title: dto.thread_title, author_name: dto.author_name,
    attachments: dto.attachments, attachment_count: dto.attachment_count,
    reason: dto.reason, priority: dto.priority, play_sound: Boolean(dto.play_sound),
    default_silent: Boolean(dto.default_silent), click: dto.click,
  };
}

function buildEnrichedPayload(db, input, { id, ctx, postId, decision, playSound, now }) {
  const ch = ctx.channelId ? db.prepare('SELECT id, team_id, type, name, display_name, resolved_display_name FROM channels WHERE id = ?').get(ctx.channelId) : null;
  const th = ctx.threadId ? db.prepare('SELECT id, title FROM threads WHERE id = ?').get(ctx.threadId) : null;
  const tp = ctx.threadId ? db.prepare('SELECT title FROM thread_passports WHERE thread_id = ?').get(ctx.threadId) : null;
  const usr = ctx.userId ? db.prepare('SELECT id, username, first_name, last_name, nickname, display_name FROM users WHERE id = ?').get(ctx.userId) : null;
  const post = postId ? db.prepare('SELECT message, file_ids_json, props_json FROM posts WHERE id = ?').get(postId) : null;
  const postProps = parseJson(post?.props_json, {});
  const extra = input.payload && typeof input.payload === 'object' ? input.payload : {};
  const dto = buildNotificationDto({
    id, thread_id: ctx.threadId, channel_id: ctx.channelId,
    team_id: str(input.teamId ?? input.team_id ?? ch?.team_id),
    channel_type: str(input.channelType ?? input.channel_type ?? ch?.type),
    channel_name: str(input.channelName ?? input.channel_name).trim() || str(ch?.resolved_display_name || ch?.display_name || ch?.name),
    thread_title: str(input.threadTitle ?? input.thread_title).trim() || str(tp?.title || th?.title),
    author_name: str(input.authorName ?? input.author_name).trim() || userDisplayName(usr),
    message: input.message !== undefined ? input.message : (extra.message !== undefined ? extra.message : (post?.message ?? '')),
    attachments: input.attachments ?? extra.attachments ?? postProps?.attachments ?? [],
    file_ids: input.fileIds ?? input.file_ids ?? extra.file_ids ?? parseJson(post?.file_ids_json, []),
    attachment_count: input.attachmentCount ?? input.attachment_count,
    kind: ctx.kind, decision_reason: decision.reason, is_mentioned: decision.is_mentioned,
    play_sound: playSound, default_silent: Boolean(decision.default_silent), created_at: now,
  });
  return { ...extra, ...dto };
}

export function emitNotification(db, input, { now = Date.now(), windowMs, onNotify, dedupe = true } = {}) {
  const postId = str(input.postId ?? input.post_id);
  if (postId && dedupe !== false) {
    const existing = db.prepare('SELECT * FROM notification_events WHERE post_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(postId);
    if (existing) {
      return { event: mapEvent(existing), suppressed: true, deduped: true, reason: 'deduped:post_id', shouldNotify: false, playSound: false, decision: parseJson(existing.decision_json, null) };
    }
  }
  const decision = decideNotification(db, input, { now });
  const ctx = { threadId: str(input.threadId), channelId: str(input.channelId), userId: str(input.userId), kind: str(input.kind, decision.is_mentioned ? 'mention' : 'reply') };
  const key = str(input.debounceKey) || debounceKey(ctx);
  const win = windowMs !== undefined ? num(windowMs, 0) : num(decision.settings?.debounce_ms, DEBOUNCE_WINDOW_MS);
  const prev = db.prepare('SELECT created_at FROM notification_events WHERE debounce_key=? AND suppressed=0 ORDER BY created_at DESC LIMIT 1').get(key);
  const debounced = decision.reason !== 'mention_override' && win > 0 && !!prev && now - num(prev.created_at) < win;
  const suppressed = !decision.shouldNotify || debounced;
  const playSound = !suppressed && Boolean(decision.playSound);
  const reason = !decision.shouldNotify ? decision.reason : (debounced ? `debounced:${win}ms` : decision.reason);
  const id = newId('ntf');
  const payload = buildEnrichedPayload(db, input, { id, ctx, postId, decision, playSound, now });
  db.prepare(`INSERT INTO notification_events
    (id,thread_id,channel_id,post_id,user_id,kind,payload_json,sound,suppressed,decision_json,debounce_key,created_at,acted_at,action)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,'')`)
    .run(id, ctx.threadId, ctx.channelId, postId, ctx.userId, ctx.kind, jsonText(payload, {}),
      playSound ? 1 : 0, suppressed ? 1 : 0, jsonText({ ...decision, debounced, suppressed, final_reason: reason }, null), key, now);
  const event = mapEvent(db.prepare('SELECT * FROM notification_events WHERE id = ?').get(id));
  const out = { event, suppressed, reason, shouldNotify: decision.shouldNotify, playSound, decision };
  if (!suppressed && typeof onNotify === 'function') onNotify(out);
  return out;
}

function classifyPost(db, post, meUsername, cache, settings) {
  let ch = cache.get(post.channel_id);
  if (ch === undefined) {
    ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(post.channel_id) || null;
    cache.set(post.channel_id, ch);
  }
  const mentioned = meUsername ? isTextMention(post.message, meUsername) : isTextMention(post.message, 'me');
  if (mentioned) return { kind: 'mention', isMentioned: true };
  if (ch && str(ch.type) === 'D') return { kind: 'dm', isMentioned: false };
  const isAlert = Boolean(ch && (num(ch.is_alert, 0) === 1 || (settings.alert_mask_enabled && findAlertMask(ch, settings.alert_masks))));
  if (isAlert) return { kind: 'alert', isMentioned: false };
  const t = db.prepare('SELECT is_following FROM threads WHERE id = ?').get(post.thread_id);
  return t && num(t.is_following) === 1 ? { kind: 'reply', isMentioned: false } : null;
}

// Контракт: backfill НИКОГДА не должен вызывать generateNotifications или двигать notify_seq (использовать realtimeOnly=false / isBackfill=true).
export function generateNotifications(db, { meId = '', now = Date.now(), windowMs, limit = 300, onNotify, realtimeOnly = true, isBackfill = false } = {}) {
  const since = num(getMeta(db, 'notify_seq'), 0);
  if (isBackfill || !realtimeOnly) return { events: [], suppressed: 0, watermark: since, skipped: 'backfill' };
  ensureChannelNotifyColumns(db);
  const me = str(meId || getMeta(db, 'me_user_id'));
  const meRow = me ? db.prepare('SELECT username FROM users WHERE id = ?').get(me) : null;
  const settings = getNotificationSettings(db);
  const rows = db.prepare('SELECT * FROM posts WHERE seq > ? AND user_id <> ? ORDER BY seq LIMIT ?').all(since, me, clampInt(limit, 1, 2000, 300));
  const events = [];
  const cache = new Map();
  let maxSeq = since;
  for (const p of rows) {
    maxSeq = Math.max(maxSeq, num(p.seq));
    const cls = classifyPost(db, p, meRow?.username, cache, settings);
    if (!cls) continue;
    events.push(emitNotification(db, {
      threadId: p.thread_id, channelId: p.channel_id, postId: p.id, userId: p.user_id,
      kind: cls.kind, isMentioned: cls.isMentioned, message: p.message, meId: me,
      payload: { message: str(p.message).slice(0, 300), create_at: num(p.create_at) },
    }, { now, windowMs, onNotify }));
  }
  setMeta(db, 'notify_seq', String(maxSeq));
  return { events, suppressed: events.filter((e) => e.suppressed).length, watermark: maxSeq };
}

export function listNotifications(db, { includeSuppressed = false, limit = 50 } = {}) {
  const sql = includeSuppressed
    ? 'SELECT * FROM notification_events ORDER BY created_at DESC, rowid DESC LIMIT ?'
    : 'SELECT * FROM notification_events WHERE suppressed=0 ORDER BY created_at DESC, rowid DESC LIMIT ?';
  return db.prepare(sql).all(clampInt(limit, 1, 500, 50)).map(mapEvent);
}

export function actOnNotification(db, id, action, { now = Date.now(), snoozeMinutes = 60 } = {}) {
  const row = db.prepare('SELECT * FROM notification_events WHERE id = ?').get(str(id));
  if (!row) throw fail(404, 'NOTIFICATION_NOT_FOUND', `Уведомление ${id} не найдено`);
  const act = str(action);
  if (!NOTIFICATION_ACTIONS.includes(act)) throw fail(400, 'BAD_ACTION', `Действия: ${NOTIFICATION_ACTIONS.join(', ')}`);
  db.prepare('UPDATE notification_events SET action=?, acted_at=? WHERE id=?').run(act, now, row.id);
  let triage = null;
  if (act === 'snooze') {
    const minutes = clampInt(snoozeMinutes, 1, 10080, 60);
    triage = setTriage(db, row.thread_id, { status: 'snoozed', snooze_until: now + minutes * 60_000 }, { now });
  }
  return { notification: mapEvent(db.prepare('SELECT * FROM notification_events WHERE id = ?').get(row.id)), triage };
}
