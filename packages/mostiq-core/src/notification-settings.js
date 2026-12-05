// Настройки уведомлений, канальные флаги (notify_enabled, sound_enabled, is_alert) и автодетект масок.
import { str, num, lower, boolInt, jsonText, parseJson, clampInt, fail } from './util.js';
export const TOAST_FONT_SIZE_DEFAULT = 15, TOAST_FONT_SIZE_MIN = 12, TOAST_FONT_SIZE_MAX = 22;

export const DEFAULT_NOTIFICATION_SETTINGS = {
  toast_font_size: TOAST_FONT_SIZE_DEFAULT,
  default_silent: true,
  alert_sound_default: true,
  mention_override: true,
  mention_sound_enabled: true,
  alert_mask_enabled: true,
  alert_masks: ['alert*', 'inc*'],
  debounce_ms: 1500,
};

const channelSchemaChecked = new WeakSet();
const settingsTableMeta = new WeakMap();

export function ensureChannelNotifyColumns(db) {
  if (channelSchemaChecked.has(db)) return;
  const cols = new Set(db.prepare('PRAGMA table_info(channels)').all().map((c) => c.name));
  if (!cols.has('notify_enabled')) db.exec('ALTER TABLE channels ADD COLUMN notify_enabled INTEGER NOT NULL DEFAULT 1');
  if (!cols.has('sound_enabled')) db.exec('ALTER TABLE channels ADD COLUMN sound_enabled INTEGER NOT NULL DEFAULT 0');
  if (!cols.has('is_alert')) db.exec('ALTER TABLE channels ADD COLUMN is_alert INTEGER NOT NULL DEFAULT 0');
  channelSchemaChecked.add(db);
}

function resolveSettingsMeta(db) {
  if (settingsTableMeta.has(db)) return settingsTableMeta.get(db);
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='app_settings'").get();
  if (!exists) {
    db.exec('CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0)');
  }
  const cols = new Set(db.prepare('PRAGMA table_info(app_settings)').all().map((c) => c.name));
  const valCol = cols.has('value_json') ? 'value_json' : (cols.has('value') ? 'value' : 'value_json');
  const tsCol = cols.has('updated_at') ? 'updated_at' : null;
  const meta = { valCol, tsCol };
  settingsTableMeta.set(db, meta);
  return meta;
}

export function getAppSetting(db, key, fallback = null) {
  const { valCol } = resolveSettingsMeta(db);
  const row = db.prepare(`SELECT ${valCol} AS val FROM app_settings WHERE key = ?`).get(str(key));
  return row ? parseJson(row.val, fallback) : fallback;
}

export function setAppSetting(db, key, value, now = Date.now()) {
  const { valCol, tsCol } = resolveSettingsMeta(db);
  const encoded = jsonText(value, '{}');
  if (tsCol) {
    db.prepare(`INSERT INTO app_settings(key,${valCol},${tsCol}) VALUES(?,?,?)
      ON CONFLICT(key) DO UPDATE SET ${valCol}=excluded.${valCol}, ${tsCol}=excluded.${tsCol}`).run(str(key), encoded, now);
  } else {
    db.prepare(`INSERT INTO app_settings(key,${valCol}) VALUES(?,?)
      ON CONFLICT(key) DO UPDATE SET ${valCol}=excluded.${valCol}`).run(str(key), encoded);
  }
  return value;
}

function normalizeNotificationSettings(raw = {}) {
  const masks = Array.isArray(raw.alert_masks)
    ? raw.alert_masks.map((m) => str(m).trim()).filter(Boolean)
    : [...DEFAULT_NOTIFICATION_SETTINGS.alert_masks];
  return {
    toast_font_size: clampInt(raw.toast_font_size ?? TOAST_FONT_SIZE_DEFAULT, TOAST_FONT_SIZE_MIN, TOAST_FONT_SIZE_MAX, TOAST_FONT_SIZE_DEFAULT),
    default_silent: raw.default_silent === undefined ? true : Boolean(raw.default_silent),
    alert_sound_default: raw.alert_sound_default === undefined ? true : Boolean(raw.alert_sound_default),
    mention_override: raw.mention_override === undefined ? true : Boolean(raw.mention_override),
    mention_sound_enabled: raw.mention_sound_enabled === undefined ? true : Boolean(raw.mention_sound_enabled),
    alert_mask_enabled: raw.alert_mask_enabled === undefined ? true : Boolean(raw.alert_mask_enabled),
    alert_masks: masks,
    debounce_ms: clampInt(raw.debounce_ms ?? DEFAULT_NOTIFICATION_SETTINGS.debounce_ms, 0, 600_000, 1500),
  };
}

export function getNotificationSettings(db) {
  return normalizeNotificationSettings(getAppSetting(db, 'notification_settings', {}) || {});
}

export function updateNotificationSettings(db, patch = {}, { now = Date.now() } = {}) {
  const next = normalizeNotificationSettings({ ...getNotificationSettings(db), ...(patch || {}) });
  setAppSetting(db, 'notification_settings', next, now);
  return next;
}

export function matchMask(text, mask) {
  const s = lower(text);
  const p = lower(mask).trim();
  if (!s || !p) return false;
  if (!p.includes('*')) return s === p;
  const parts = p.split('*');
  if (parts.length === 2 && parts[1] === '') return s.startsWith(parts[0]);
  if (parts.length === 2 && parts[0] === '') return s.endsWith(parts[1]);
  let pos = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    if (i === 0) {
      if (!s.startsWith(part)) return false;
      pos = part.length;
    } else if (i === parts.length - 1) {
      return s.indexOf(part, pos) !== -1 && s.endsWith(part);
    } else {
      const idx = s.indexOf(part, pos);
      if (idx === -1) return false;
      pos = idx + part.length;
    }
  }
  return true;
}

export function findAlertMask(channel, masks = []) {
  if (!channel || !Array.isArray(masks) || !masks.length) return null;
  const names = [channel.name, channel.display_name, channel.resolved_display_name].map(str).filter(Boolean);
  for (const mask of masks) {
    if (names.some((name) => matchMask(name, mask))) return mask;
  }
  return null;
}

export function detectAlertChannels(db, { masks, apply = false } = {}) {
  ensureChannelNotifyColumns(db);
  const effectiveMasks = Array.isArray(masks) && masks.length
    ? masks.map((m) => str(m).trim()).filter(Boolean)
    : getNotificationSettings(db).alert_masks;
  const rows = db.prepare('SELECT * FROM channels ORDER BY id').all();
  const matched = [];
  let updated = 0;
  for (const ch of rows) {
    const hit = findAlertMask(ch, effectiveMasks);
    if (!hit) continue;
    const wasAlert = num(ch.is_alert, 0);
    if (apply && wasAlert !== 1) {
      db.prepare('UPDATE channels SET is_alert = 1 WHERE id = ?').run(ch.id);
      updated += 1;
    }
    matched.push({
      id: ch.id, name: str(ch.name),
      display_name: str(ch.display_name || ch.resolved_display_name || ch.name),
      matched_mask: hit, was_alert: wasAlert, is_alert: apply ? 1 : wasAlert,
    });
  }
  return { masks: effectiveMasks, apply: Boolean(apply), matched, updated };
}

export function updateChannelNotifications(db, channelId, patch = {}) {
  ensureChannelNotifyColumns(db);
  const id = str(channelId);
  const row = db.prepare(`SELECT * FROM channels
    WHERE id = ? OR lower(name) = lower(?) OR lower(display_name) = lower(?) OR lower(resolved_display_name) = lower(?)`).get(id, id, id, id);
  if (!row) throw fail(404, 'CHANNEL_NOT_FOUND', `Канал ${id} не найден`);
  const notifyEnabled = patch.notify_enabled === undefined ? num(row.notify_enabled, 1) : boolInt(patch.notify_enabled);
  const soundEnabled = patch.sound_enabled === undefined ? num(row.sound_enabled, 0) : boolInt(patch.sound_enabled);
  const isAlert = patch.is_alert === undefined ? num(row.is_alert, 0) : boolInt(patch.is_alert);
  db.prepare('UPDATE channels SET notify_enabled=?, sound_enabled=?, is_alert=? WHERE id=?')
    .run(notifyEnabled, soundEnabled, isAlert, row.id);
  const updated = db.prepare('SELECT * FROM channels WHERE id = ?').get(row.id);
  return {
    id: updated.id, name: str(updated.name),
    display_name: str(updated.display_name || updated.resolved_display_name || updated.name),
    notify_enabled: num(updated.notify_enabled, 1),
    sound_enabled: num(updated.sound_enabled, 0),
    is_alert: num(updated.is_alert, 0),
  };
}
