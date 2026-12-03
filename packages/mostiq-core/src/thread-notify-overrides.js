// Единственный владелец таблицы thread_notification_overrides (per-thread notify_enabled/sound_enabled, NULL = fallback к каналу).
import { fail, num, str } from './util.js';

function nullableBoolInt(val) {
  if (val === null) return null;
  if (val === undefined) return undefined;
  return val === true || val === 1 || val === '1' ? 1 : 0;
}

function hasOverridesTable(db) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='thread_notification_overrides'").get());
}

export function getThreadNotifyOverridesMap(db, threadIds = []) {
  const map = new Map();
  if (!threadIds.length || !hasOverridesTable(db)) return map;
  const clean = Array.from(new Set(threadIds.map((id) => str(id).trim()).filter(Boolean)));
  if (!clean.length) return map;
  const qs = clean.map(() => '?').join(',');
  for (const row of db.prepare(`SELECT * FROM thread_notification_overrides WHERE thread_id IN (${qs})`).all(...clean)) {
    map.set(row.thread_id, row);
  }
  return map;
}

export function mergeThreadEffectiveNotify(db, threadId, baseNotify) {
  if (!hasOverridesTable(db)) return baseNotify;
  const ov = db.prepare('SELECT notify_enabled, sound_enabled, revision FROM thread_notification_overrides WHERE thread_id = ?').get(str(threadId));
  if (!ov) return baseNotify;
  const notifyEnabled = ov.notify_enabled === null || ov.notify_enabled === undefined
    ? baseNotify.notify_enabled
    : num(ov.notify_enabled, 1);
  const soundEnabled = notifyEnabled === 0
    ? 0
    : (ov.sound_enabled === null || ov.sound_enabled === undefined ? baseNotify.sound_enabled : num(ov.sound_enabled, 0));
  return {
    ...baseNotify,
    notify_enabled: notifyEnabled,
    sound_enabled: soundEnabled,
    thread_notify_override: ov.notify_enabled ?? null,
    thread_sound_override: ov.sound_enabled ?? null,
    notify_revision: num(ov.revision, 0),
  };
}

export function updateThreadNotifications(db, threadId, patch = {}, { now = Date.now() } = {}) {
  const id = str(threadId).trim();
  const thread = db.prepare('SELECT id, channel_id FROM threads WHERE id = ?').get(id);
  if (!thread) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${id} не найден`);
  const ch = db.prepare('SELECT notify_enabled, sound_enabled FROM channels WHERE id = ?').get(thread.channel_id);
  const existing = hasOverridesTable(db)
    ? db.prepare('SELECT * FROM thread_notification_overrides WHERE thread_id = ?').get(id)
    : null;
  if (patch.expected_revision !== undefined && num(existing?.revision, 0) !== num(patch.expected_revision, 0)) {
    throw fail(409, 'REVISION_CONFLICT', 'Конфликт ревизии настроек уведомлений треда');
  }
  const nextNotify = patch.notify_enabled === undefined ? (existing?.notify_enabled ?? null) : nullableBoolInt(patch.notify_enabled);
  const nextSound = patch.sound_enabled === undefined ? (existing?.sound_enabled ?? null) : nullableBoolInt(patch.sound_enabled);
  const nextRev = num(existing?.revision, 0) + 1;

  db.prepare(`
    INSERT INTO thread_notification_overrides(thread_id, notify_enabled, sound_enabled, revision, updated_at)
    VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(thread_id) DO UPDATE SET
      notify_enabled = excluded.notify_enabled,
      sound_enabled = excluded.sound_enabled,
      revision = excluded.revision,
      updated_at = excluded.updated_at
  `).run(id, nextNotify, nextSound, nextRev, now);

  const effNotify = nextNotify === null ? num(ch?.notify_enabled, 1) : nextNotify;
  const effSound = effNotify === 0 ? 0 : (nextSound === null ? num(ch?.sound_enabled, 0) : nextSound);
  return {
    thread_id: id,
    channel_id: thread.channel_id,
    notify_enabled: effNotify,
    sound_enabled: effSound,
    override_notify_enabled: nextNotify,
    override_sound_enabled: nextSound,
    revision: nextRev,
  };
}
