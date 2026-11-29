// Уведомления: всегда без звука, дебаунс серий, подавление по anti-noise с трассировкой.
import { decide } from './anti-noise.js';
import { getMeta, setMeta } from './db.js';
import { setTriage } from './triage.js';
import { newId, str, num, lower, jsonText, parseJson, clampInt, fail } from './util.js';

export const DEBOUNCE_WINDOW_MS = 45_000;
export const NOTIFICATION_ACTIONS = ['open', 'dismiss', 'snooze'];

export function debounceKey({ threadId, channelId, userId, kind }) {
  return [str(kind), str(channelId), str(threadId), str(userId)].join('|');
}

export function mapEvent(row) {
  return {
    id: row.id, thread_id: row.thread_id, channel_id: row.channel_id, post_id: row.post_id,
    user_id: row.user_id, kind: row.kind, payload: parseJson(row.payload_json, {}),
    sound: num(row.sound), suppressed: num(row.suppressed), decision: parseJson(row.decision_json, null),
    debounce_key: str(row.debounce_key), created_at: num(row.created_at),
    acted_at: num(row.acted_at), action: str(row.action),
  };
}

export function emitNotification(db, input, { now = Date.now(), windowMs = DEBOUNCE_WINDOW_MS } = {}) {
  const ctx = { threadId: str(input.threadId), channelId: str(input.channelId), userId: str(input.userId), kind: str(input.kind, 'reply') };
  const decision = decide(db, ctx, { now });
  const key = str(input.debounceKey) || debounceKey(ctx);
  const prev = db.prepare('SELECT created_at FROM notification_events WHERE debounce_key=? AND suppressed=0 ORDER BY created_at DESC LIMIT 1').get(key);
  const debounced = !!prev && now - num(prev.created_at) < windowMs;
  const suppressed = decision.hidden || debounced;
  const reason = decision.hidden ? decision.reason : (debounced ? `Дебаунс ${windowMs} мс: серия объединена` : 'Доставлено без звука');
  const id = newId('ntf');
  db.prepare(`INSERT INTO notification_events
    (id,thread_id,channel_id,post_id,user_id,kind,payload_json,sound,suppressed,decision_json,debounce_key,created_at,acted_at,action)
    VALUES(?,?,?,?,?,?,?,0,?,?,?,?,0,'')`)
    .run(id, ctx.threadId, ctx.channelId, str(input.postId), ctx.userId, ctx.kind,
      jsonText(input.payload, {}), suppressed ? 1 : 0, jsonText({ ...decision, reason }, null), key, now);
  const row = db.prepare('SELECT * FROM notification_events WHERE id = ?').get(id);
  return { event: mapEvent(row), suppressed, reason, decision };
}

function classifyKind(db, post, mention, cache) {
  let type = cache.get(post.channel_id);
  if (type === undefined) {
    const row = db.prepare('SELECT type FROM channels WHERE id = ?').get(post.channel_id);
    type = row ? str(row.type) : '';
    cache.set(post.channel_id, type);
  }
  if (type === 'D') return 'dm';
  if (mention && lower(post.message).includes(mention)) return 'mention';
  const t = db.prepare('SELECT is_following FROM threads WHERE id = ?').get(post.thread_id);
  return t && num(t.is_following) === 1 ? 'reply' : null;
}

export function generateNotifications(db, { meId = '', now = Date.now(), windowMs = DEBOUNCE_WINDOW_MS, limit = 300 } = {}) {
  const me = str(meId || getMeta(db, 'me_user_id'));
  const meRow = me ? db.prepare('SELECT username FROM users WHERE id = ?').get(me) : null;
  const mention = meRow && meRow.username ? `@${lower(meRow.username)}` : null;
  const since = num(getMeta(db, 'notify_seq'), 0);
  const rows = db.prepare('SELECT * FROM posts WHERE seq > ? AND user_id <> ? ORDER BY seq LIMIT ?').all(since, me, clampInt(limit, 1, 2000, 300));
  const events = [];
  const cache = new Map();
  let maxSeq = since;
  for (const p of rows) {
    maxSeq = Math.max(maxSeq, num(p.seq));
    const kind = classifyKind(db, p, mention, cache);
    if (!kind) continue;
    events.push(emitNotification(db, {
      threadId: p.thread_id, channelId: p.channel_id, postId: p.id, userId: p.user_id, kind,
      payload: { message: str(p.message).slice(0, 300), create_at: num(p.create_at) },
    }, { now, windowMs }));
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
