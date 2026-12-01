// Единый источник идентичности текущего пользователя и эпохи MM-сессии.
import { getMeta, setMeta, getSetting, setSetting } from './db.js';

const ME_USER_ID_KEY = 'mm_me_user_id';
const SESSION_EPOCH_KEY = 'mm_session_epoch';

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function resolveSelf(msg, meUserId) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.is_me === true) return true;
  if (msg.user_id === 'me') return true;
  if (!meUserId || typeof meUserId !== 'string' || !meUserId.trim()) return null;
  if (typeof msg.user_id === 'string' && msg.user_id.trim().length > 0) {
    return msg.user_id === meUserId;
  }
  if (msg.is_me === false) return false;
  return null;
}

export function readMeUserId(db) {
  return nonEmptyString(getSetting(db, ME_USER_ID_KEY, null))
    ?? nonEmptyString(getMeta(db, 'me_user_id'))
    ?? null;
}

export function readSessionEpoch(db) {
  const value = Number(getSetting(db, SESSION_EPOCH_KEY, 0));
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function bumpSessionEpoch(db) {
  const epoch = readSessionEpoch(db) + 1;
  setSetting(db, SESSION_EPOCH_KEY, epoch);
  return epoch;
}

export function writeIdentity(db, userId, { epoch, expectedEpoch } = {}) {
  if (epoch !== undefined && expectedEpoch !== undefined && epoch !== expectedEpoch) {
    return { written: false, reason: 'STALE_SESSION_EPOCH' };
  }
  setSetting(db, ME_USER_ID_KEY, userId);
  setMeta(db, 'me_user_id', userId);
  return { written: true };
}

export function clearIdentity(db) {
  db.prepare('DELETE FROM app_settings WHERE key = ?').run(ME_USER_ID_KEY);
  setMeta(db, 'me_user_id', '');
  return bumpSessionEpoch(db);
}
