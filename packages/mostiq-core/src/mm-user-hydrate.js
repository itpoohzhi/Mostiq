// On-demand дозагрузка отсутствующих профилей пользователей Mattermost в таблицу users.
import { getAppSetting } from './notification-settings.js';
import { readSecretFile } from './secret-store.js';
import { assertSafeMmUrl, DEFAULT_MM_URL } from './mm-session.js';
import { str } from './util.js';

const NEG_TTL_MS = 300_000;
const negCacheByDb = new WeakMap();

function getNegMap(db) {
  let m = negCacheByDb.get(db);
  if (!m) { m = new Map(); negCacheByDb.set(db, m); }
  return m;
}

export async function ensureMissingUsersInDb(db, dataDir, rawIds, { fetchImpl = globalThis.fetch, timeoutMs = 2500 } = {}) {
  if (!db || !dataDir || typeof fetchImpl !== 'function') return 0;
  const hasUsers = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get();
  if (!hasUsers) return 0;
  const token = readSecretFile(dataDir, 'mm-session-token');
  if (!token) return 0;
  const neg = getNegMap(db);
  const now = Date.now();
  const unique = [];
  const seen = new Set();
  for (const raw of Array.isArray(rawIds) ? rawIds : []) {
    const id = str(raw).trim();
    if (!id || seen.has(id) || id === 'me') continue;
    seen.add(id);
    const negTs = neg.get(id);
    if (negTs !== undefined && now - negTs < NEG_TTL_MS) continue;
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) unique.push(id);
  }
  if (!unique.length) return 0;
  const mmUrl = assertSafeMmUrl(str(getAppSetting(db, 'mm_url', DEFAULT_MM_URL), DEFAULT_MM_URL));
  const upsert = db.prepare(`INSERT INTO users(id,username,first_name,last_name,display_name,nickname,is_bot) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, last_name=excluded.last_name, display_name=excluded.display_name, nickname=excluded.nickname, is_bot=excluded.is_bot`);
  let added = 0;
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${mmUrl}/api/v4/users/ids`, {
        method: 'POST',
        headers: { authorization: `Bearer ${str(token)}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(chunk),
        redirect: 'error',
        signal: ac.signal,
      });
      if (!res.ok) continue;
      const list = await res.json();
      const got = new Set();
      for (const u of Array.isArray(list) ? list : []) {
        const uid = str(u?.id).trim();
        if (!uid) continue;
        got.add(uid);
        neg.delete(uid);
        const full = `${str(u.first_name)} ${str(u.last_name)}`.trim() || str(u.nickname) || str(u.username);
        upsert.run(uid, str(u.username), str(u.first_name), str(u.last_name), full, str(u.nickname), u.is_bot ? 1 : 0);
        added += 1;
      }
      for (const uid of chunk) { if (!got.has(uid)) neg.set(uid, Date.now()); }
    } catch { /* non-fatal: keep UI responsive */ } finally { clearTimeout(timer); }
  }
  return added;
}

function isMissingAuthorLabel(label, userId, hydrateState) {
  if (hydrateState === 'pending') return true;
  const s = String(label || '').trim();
  return !s || s === 'Участник' || (userId && s === userId);
}

// Обходит все места, где могут лежать посты (posts, items[], items[].post/posts/collapsed_items).
function forEachPost(obj, fn) {
  for (const p of obj?.posts || []) fn(p);
  for (const item of obj?.items || []) {
    fn(item);
    fn(item?.post);
    for (const sub of item?.posts || []) fn(sub);
    for (const sub of item?.collapsed_items || []) fn(sub);
  }
}

// После попытки гидрации: оставшиеся pending превращаются в failed (UI покажет «Неизвестный пользователь»).
export function markUnresolvedAuthors(obj) {
  forEachPost(obj, (p) => { if (p && typeof p === 'object' && p.hydrate_state === 'pending') p.hydrate_state = 'failed'; });
  return obj;
}

export async function hydrateThreadViewUsers(db, deps, view) {
  const missingIds = new Set();
  forEachPost(view, (p) => {
    if (!p || !p.user_id) return;
    if (isMissingAuthorLabel(p.author ?? p.author_name, p.user_id, p.hydrate_state)) {
      missingIds.add(p.user_id);
    }
  });
  if (view?.thread?.author_id && isMissingAuthorLabel(view.thread.author_name, view.thread.author_id)) {
    missingIds.add(view.thread.author_id);
  }
  return missingIds.size ? ensureMissingUsersInDb(db, deps?.dataDir, [...missingIds], { fetchImpl: deps?.fetchImpl }) : 0;
}
