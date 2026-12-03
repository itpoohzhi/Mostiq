// Прокси аватаров Mattermost: GET /api/v4/users/:id/image + дисковый кэш на локальном APFS.
// Кэш — только в <dataDir>/avatars (никогда Google Drive); токен наружу не отдаётся; write-запросов нет.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync, chmodSync, existsSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { assertSafeMmOrigin, MM_MAX_RESPONSE_BYTES } from './mm-allowlist.js';
import { assertWritablePathStrict, assertNotDrivePath, resolveCanonicalNearestParent } from './path-containment.js';
import { fail, str } from './util.js';

// Безопасный алфавит id без точек и слэшей (MM-id — 26 символов [a-z0-9]); защита от traversal.
export const AVATAR_USER_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
export const AVATAR_CONTENT_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// Значения по умолчанию: таймаут — как у mmFetchGet, лимит размера — общий MM_MAX_RESPONSE_BYTES.
// TTL свежести кэша не замерялся: переопределяется опцией ttlMs / env MM_AVATAR_TTL_MS (после TTL — ревалидация по ETag).
export const AVATAR_DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const AVATAR_TIMEOUT_MS = 15000;
const AVATARS_DIR = 'avatars';

const inflight = new Map();

export function assertSafeAvatarUserId(userId) {
  const id = str(userId);
  if (!AVATAR_USER_ID_RE.test(id)) throw fail(400, 'AVATAR_BAD_USER_ID', 'Некорректный идентификатор пользователя');
  return id;
}

function normalizeContentType(raw) {
  const ct = str(raw).split(';')[0].trim().toLowerCase();
  return AVATAR_CONTENT_TYPES.includes(ct) ? ct : '';
}

function cacheFiles(dataDir, origin, userId) {
  // Имя файла — хэш origin+id: изоляция кэша по серверу, без коллизий регистра на APFS и пользовательских символов в пути.
  const key = createHash('sha256').update(`${origin}\0${userId}`).digest('hex');
  const dir = path.join(dataDir, AVATARS_DIR);
  return { dir, bin: path.join(dir, `${key}.bin`), meta: path.join(dir, `${key}.json`) };
}

function assertAvatarDirectory(dir, dataDir) {
  assertNotDrivePath(dir);
  assertNotDrivePath(dataDir);
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) throw fail(403, 'SYMLINK_FORBIDDEN', 'Каталог аватаров должен быть обычным каталогом');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const base = resolveCanonicalNearestParent(dataDir);
  const target = resolveCanonicalNearestParent(dir);
  if (target !== base && !target.startsWith(base + path.sep)) throw fail(403, 'DATA_DIR_ESCAPE', 'Каталог аватаров выходит за пределы dataDir');
}

function readCache(files) {
  try {
    if (!existsSync(files.bin) || !existsSync(files.meta)) return null;
    const meta = JSON.parse(readFileSync(files.meta, 'utf8'));
    const contentType = normalizeContentType(meta?.contentType);
    const buffer = readFileSync(files.bin);
    if (!contentType || !buffer.byteLength) return null;
    return { contentType, buffer, etag: str(meta.etag), fetchedAt: Number(meta.fetchedAt) || 0 };
  } catch {
    return null; // битый кэш = промах, не ошибка
  }
}

function atomicWrite(file, data, dataDir) {
  const safe = assertWritablePathStrict(file, dataDir);
  const tmp = `${safe}.${process.pid}.${Date.now()}.tmp`;
  assertWritablePathStrict(tmp, dataDir);
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, safe);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function writeCache(files, dataDir, entry) {
  try {
    assertAvatarDirectory(files.dir, dataDir);
    mkdirSync(files.dir, { recursive: true, mode: 0o700 });
    atomicWrite(files.bin, entry.buffer, dataDir);
    atomicWrite(files.meta, JSON.stringify({ contentType: entry.contentType, etag: entry.etag, fetchedAt: entry.fetchedAt }), dataDir);
  } catch {
    // Ошибка диска не должна ломать выдачу аватара: отдаём свежий ответ без кэширования.
  }
}

async function readLimitedBuffer(res, maxBytes) {
  const cl = res.headers?.get?.('content-length');
  if (cl && Number(cl) > maxBytes) throw fail(413, 'AVATAR_TOO_LARGE', 'Аватар превышает лимит размера');
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw fail(413, 'AVATAR_TOO_LARGE', 'Аватар превышает лимит размера');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) throw fail(413, 'AVATAR_TOO_LARGE', 'Аватар превышает лимит размера');
  return buf;
}

const miss = (status, code) => ({ ok: false, fallback: true, status, code });
const hit = (entry, fromCache, extra = {}) => ({
  ok: true, contentType: entry.contentType, buffer: entry.buffer, etag: entry.etag, fromCache, ...extra,
});

async function loadAvatar({ dataDir, origin, token, userId, fetchImpl, now, ttlMs, timeoutMs, maxBytes }) {
  const files = cacheFiles(dataDir, origin, userId);
  const cached = readCache(files);
  if (cached && now - cached.fetchedAt < ttlMs && now >= cached.fetchedAt) return hit(cached, true);
  const staleOrMiss = (status, code) => (cached ? hit(cached, true, { stale: true }) : miss(status, code));
  try {
    const headers = { authorization: `Bearer ${str(token)}`, accept: 'image/*' };
    if (cached?.etag) headers['if-none-match'] = cached.etag;
    const res = await fetchImpl(`${origin}/api/v4/users/${userId}/image`, {
      method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res || res.type === 'opaqueredirect' || res.redirected) return staleOrMiss(502, 'AVATAR_REDIRECT_DENIED');
    if (res.status === 304 && cached) {
      const fresh = { ...cached, fetchedAt: now };
      writeCache(files, dataDir, fresh);
      return hit(fresh, true);
    }
    if (res.status === 404) return miss(404, 'AVATAR_NOT_FOUND');
    if (!res.ok) return staleOrMiss(res.status === 401 ? 401 : 502, res.status === 401 ? 'AVATAR_UNAUTHORIZED' : 'AVATAR_UPSTREAM_ERROR');
    const contentType = normalizeContentType(res.headers?.get?.('content-type'));
    if (!contentType) return staleOrMiss(502, 'AVATAR_BAD_CONTENT_TYPE');
    const buffer = await readLimitedBuffer(res, maxBytes);
    if (!buffer.byteLength) return staleOrMiss(502, 'AVATAR_EMPTY');
    const entry = { contentType, buffer, etag: str(res.headers?.get?.('etag')), fetchedAt: now };
    writeCache(files, dataDir, entry);
    return hit(entry, false);
  } catch (err) {
    return staleOrMiss(err?.status === 413 ? 413 : 502, err?.status === 413 ? 'AVATAR_TOO_LARGE' : 'AVATAR_NETWORK_ERROR');
  }
}

// Возвращает { ok:true, contentType, buffer, etag, fromCache[, stale] } либо { ok:false, fallback:true, status, code }.
// Никогда не бросает: вызывающий (HTTP-роут) решает, отдать placeholder или статус.
export async function getMmAvatar({
  dataDir, mmUrl, token, userId, fetchImpl = globalThis.fetch, now = Date.now(),
  ttlMs = Number(process.env.MM_AVATAR_TTL_MS) || AVATAR_DEFAULT_TTL_MS,
  timeoutMs = AVATAR_TIMEOUT_MS, maxBytes = MM_MAX_RESPONSE_BYTES,
} = {}) {
  let id;
  let origin;
  try {
    id = assertSafeAvatarUserId(userId);
    origin = assertSafeMmOrigin(mmUrl);
    assertAvatarDirectory(path.join(str(dataDir) || '.', AVATARS_DIR), str(dataDir));
  } catch (err) {
    return miss(err?.status || 400, err?.code || 'AVATAR_BAD_REQUEST');
  }
  if (typeof fetchImpl !== 'function') return miss(500, 'AVATAR_NO_FETCH');
  if (!str(token)) return miss(401, 'AVATAR_UNAUTHORIZED');
  const limit = Math.min(MM_MAX_RESPONSE_BYTES, Math.max(1, Math.trunc(Number(maxBytes) || MM_MAX_RESPONSE_BYTES)));
  const key = `${path.resolve(dataDir)}\0${origin}\0${id}`;
  if (inflight.has(key)) return inflight.get(key);
  const job = loadAvatar({ dataDir, origin, token, userId: id, fetchImpl, now, ttlMs, timeoutMs, maxBytes: limit })
    .catch(() => miss(502, 'AVATAR_INTERNAL_ERROR'))
    .finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}
