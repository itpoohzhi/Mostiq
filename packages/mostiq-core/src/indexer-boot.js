// Порядок старта индексатора и события шины: сессия → Worker; mm.synced / reconnect / session.saved будят цикл.
import { getAppSetting } from './notification-settings.js';
import { readSecretFile } from './secret-store.js';
import { DEFAULT_MM_URL } from './mm-session.js';
import { getMeta } from './db.js';
import { str } from './util.js';

const WAKE_MIN_GAP_MS = 5000;

// Сессия для Worker-а: токен из secret-store (или resolveRun), baseUrl из настроек с fallback на DEFAULT_MM_URL.
// Токен живёт только в памяти Worker-а и не логируется. Без токена возвращает null (waiting_session).
export function createSessionResolver({ db, dataDir = '', resolveRun = null, fetchImpl = globalThis.fetch } = {}) {
  return async () => {
    const ctx = resolveRun ? await resolveRun({ db, dataDir, fetchImpl }) : {};
    const token = str(ctx?.token || (dataDir ? readSecretFile(dataDir, 'mm-session-token') : '')).trim();
    if (!token) return null;
    const baseUrl = str(ctx?.mmUrl || getAppSetting(db, 'mm_url', '') || DEFAULT_MM_URL).trim();
    return { baseUrl, token, meUserId: str(getMeta(db, 'me_user_id')) };
  };
}

// События шины → причина wake. Реконнект WS учитывается только на переходе в connected; wake не чаще раза в 5 с.
export function createBusWaker(wake, { now = Date.now } = {}) {
  let wsStatus = '';
  let lastAt = 0;
  const fire = (reason) => {
    const t = now();
    if (reason !== 'session.saved' && t - lastAt < WAKE_MIN_GAP_MS) return;
    lastAt = t;
    wake(reason);
  };
  return (type, payload) => {
    if (type === 'mm.synced') fire('mm.synced');
    else if (type === 'mm.session.updated') fire('session.saved');
    else if (type === 'mm.realtime.status') {
      const next = str(payload?.status).toLowerCase();
      if (next === 'connected' && wsStatus !== 'connected') fire('ws.reconnect');
      wsStatus = next;
    }
  };
}

// main-соединение: busy_timeout, чтобы короткие записи ждали writer-lock Worker-а, а не падали.
export const applyMainPragmas = (db) => { try { db.exec('PRAGMA busy_timeout = 5000'); } catch { /* закрытая БД */ } };

// server.js: await restoreMmSession() → start() → wake('session.saved'). Ошибка восстановления не блокирует старт.
export async function bootIndexer({ restoreSession = null, start, wake, isClosed = () => false } = {}) {
  try { await restoreSession?.(); } catch { /* офлайн: Worker стартует в waiting_session и проснётся по session */ }
  if (isClosed()) return false;
  await start();
  wake('session.saved');
  return true;
}
