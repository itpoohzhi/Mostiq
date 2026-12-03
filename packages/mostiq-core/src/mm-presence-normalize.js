// Нормализация presence Mattermost: статус пользователя и customStatus (props.customStatus) -> безопасный DTO.
import { num, str } from './util.js';

export const PRESENCE_STATUSES = Object.freeze(['online', 'away', 'dnd', 'offline']);
const PRESENCE_SET = new Set(PRESENCE_STATUSES);

// Строгий белый список: всё, что не online|away|dnd|offline (включая регистр и пробелы), считается offline.
export function normalizePresenceStatus(raw) {
  return typeof raw === 'string' && PRESENCE_SET.has(raw) ? raw : 'offline';
}

// expires_at у MM — ISO-строка (нулевая дата 0001-01-01 = бессрочно) либо число (epoch ms). Результат: epoch ms, 0 = бессрочно.
function parseExpiresAt(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const ms = typeof raw === 'number' ? raw : Date.parse(str(raw));
  return Number.isFinite(ms) && ms > 0 ? Math.trunc(ms) : 0;
}

function toObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// customStatus: JSON-строка или объект { emoji, text, duration, expires_at } -> { emoji, text, expires_at } | null.
// null: нет данных, битый JSON, пустые emoji и text либо срок действия уже истёк на момент now().
export function normalizeCustomStatus(raw, { now = Date.now } = {}) {
  const obj = toObject(raw);
  if (!obj) return null;
  const emoji = str(typeof obj.emoji === 'string' ? obj.emoji : '').trim().replace(/^:+|:+$/g, '');
  const text = str(typeof obj.text === 'string' ? obj.text : '').trim();
  if (!emoji && !text) return null;
  const expiresAt = parseExpiresAt(obj.expires_at);
  const nowMs = typeof now === 'function' ? num(now(), Date.now()) : num(now, Date.now());
  if (expiresAt > 0 && expiresAt <= nowMs) return null;
  return { emoji, text, expires_at: expiresAt };
}

// props пользователя MM бывают объектом или JSON-строкой; достаём из них только customStatus.
export function extractCustomStatusRaw(userRow) {
  const props = toObject(userRow?.props);
  return props ? props.customStatus : undefined;
}

// Единственная форма наружу: ровно user_id/status/last_activity_at/custom_status, без manual/email/auth_data и прочего апстрима.
export function toPresenceDto(userId, statusRow, userRow, { now = Date.now } = {}) {
  return {
    user_id: str(userId),
    status: normalizePresenceStatus(statusRow?.status),
    last_activity_at: Math.max(0, num(statusRow?.last_activity_at, 0)),
    custom_status: normalizeCustomStatus(extractCustomStatusRaw(userRow), { now }),
  };
}

// Тело кастомного статуса для записи в MM: валидный emoji/text/duration/expires_at (ISO) либо null, если нечего писать.
export function buildCustomStatusPayload(input, { now = Date.now } = {}) {
  const cs = normalizeCustomStatus(input, { now });
  if (!cs) return null;
  const duration = typeof input?.duration === 'string' ? input.duration.trim() : '';
  return {
    emoji: cs.emoji,
    text: cs.text,
    ...(duration ? { duration } : {}),
    ...(cs.expires_at > 0 ? { expires_at: new Date(cs.expires_at).toISOString() } : {}),
  };
}
