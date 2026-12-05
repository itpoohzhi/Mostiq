// GET-only прокси вложений с изоляцией локального кэша по активной сессии.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, lstatSync, readFileSync, writeFileSync, chmodSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { assertSafeMmOrigin, MM_MAX_RESPONSE_BYTES } from './mm-allowlist.js';
import { AVATAR_DEFAULT_TTL_MS } from './mm-avatar.js';
import { assertNotDrivePath, resolveCanonicalNearestParent, assertWritablePathStrict } from './path-containment.js';
import { fail, str } from './util.js';

export const FILE_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
export const FILE_INLINE_CONTENT_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const inflight = new Map();
const hash = (value) => createHash('sha256').update(value).digest('hex');
export function assertSafeFileId(fileId) {
  if (!FILE_ID_RE.test(str(fileId))) throw fail(400, 'FILE_BAD_ID', 'Некорректный идентификатор файла');
  return str(fileId);
}
function regular(file, directory = false) {
  try {
    const st = lstatSync(file);
    if (st.isSymbolicLink() || !(directory ? st.isDirectory() : st.isFile())) throw fail(403, 'SYMLINK_FORBIDDEN', 'Симлинки и специальные файлы запрещены');
    return st;
  } catch (err) { if (err?.code !== 'ENOENT') throw err; return null; }
}
function cachePaths(dataDir, key) {
  const dir = path.join(dataDir, 'files');
  assertNotDrivePath(dataDir); assertNotDrivePath(dir);
  regular(dataDir, true); regular(dir, true);
  const base = resolveCanonicalNearestParent(dataDir), target = resolveCanonicalNearestParent(dir);
  if (target !== base && !target.startsWith(base + path.sep)) throw fail(403, 'DATA_DIR_ESCAPE', 'Кэш выходит за пределы dataDir');
  assertWritablePathStrict(path.join(dir, '.cache-probe'), dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
  const bin = path.join(dir, `${key}.bin`), meta = path.join(dir, `${key}.json`);
  for (const file of [bin, meta]) { regular(file); assertWritablePathStrict(file, dataDir); }
  return { bin, meta };
}
function atomicWrite(file, data, dataDir) {
  regular(file);
  const tmp = `${assertWritablePathStrict(file, dataDir)}.${randomUUID()}.tmp`;
  assertWritablePathStrict(tmp, dataDir);
  try {
    writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
    chmodSync(tmp, 0o600); renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
}
function safeFilename(raw, id) {
  const match = /filename\s*=\s*(?:"([^"]*)"|([^;]*))/i.exec(str(raw));
  const name = str(match?.[1] ?? match?.[2]).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128);
  return name && /[A-Za-z0-9]/.test(name) ? name : `${id}.bin`;
}
function response(entry, fromCache) {
  const inline = FILE_INLINE_CONTENT_TYPES.includes(entry.contentType);
  return { ok: true, buffer: entry.buffer, fromCache, headers: {
    'content-type': inline ? entry.contentType : 'application/octet-stream',
    'content-disposition': inline ? 'inline' : `attachment; filename="${entry.name}"`,
    'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
  } };
}
async function readLimited(res) {
  const tooLarge = () => fail(413, 'FILE_TOO_LARGE', 'Файл превышает лимит размера');
  if (Number(res.headers?.get?.('content-length')) > MM_MAX_RESPONSE_BYTES) throw tooLarge();
  if (res.body?.getReader) {
    const reader = res.body.getReader(), chunks = []; let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MM_MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => {}); throw tooLarge(); }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.byteLength > MM_MAX_RESPONSE_BYTES) throw tooLarge();
  return buffer;
}
async function load({ files, dataDir, origin, id, variant, token, fetchImpl, now, ttlMs }) {
  try {
    const metaStat = regular(files.meta), binStat = regular(files.bin);
    if (metaStat && binStat && binStat.size <= MM_MAX_RESPONSE_BYTES) {
      const meta = JSON.parse(readFileSync(files.meta, 'utf8'));
      if (now >= meta.fetchedAt && now - meta.fetchedAt < ttlMs) {
        return response({ buffer: readFileSync(files.bin), contentType: str(meta.contentType), name: safeFilename(`filename="${str(meta.name)}"`, id) }, true);
      }
    }
  } catch (err) { if (err?.status) throw err; /* Повреждённый кэш перечитываем из MM. */ }
  let res;
  try {
    res = await fetchImpl(`${origin}/api/v4/files/${id}${variant === 'thumbnail' ? '/thumbnail' : ''}`, {
      method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000),
    });
  } catch { throw fail(502, 'FILE_UPSTREAM_ERROR', 'Не удалось загрузить файл Mattermost'); }
  if (!res || res.type === 'opaqueredirect' || res.redirected || (res.status >= 300 && res.status < 400)) throw fail(502, 'FILE_REDIRECT_DENIED', 'Редиректы файлов запрещены');
  if (!res.ok) throw fail(res.status === 401 ? 401 : res.status === 404 ? 404 : 502, res.status === 401 ? 'FILE_UNAUTHORIZED' : 'FILE_UPSTREAM_ERROR', 'Файл Mattermost недоступен');
  let buffer;
  try { buffer = await readLimited(res); }
  catch (err) { throw err?.code === 'FILE_TOO_LARGE' ? err : fail(502, 'FILE_UPSTREAM_ERROR', 'Не удалось прочитать файл Mattermost'); }
  const contentType = str(res.headers?.get?.('content-type')).split(';')[0].trim().toLowerCase();
  const name = safeFilename(res.headers?.get?.('content-disposition'), id);
  const entry = { buffer, contentType, name, fetchedAt: now };
  atomicWrite(files.bin, buffer, dataDir);
  atomicWrite(files.meta, JSON.stringify({ contentType, name, fetchedAt: now }), dataDir);
  return response(entry, false);
}
export async function getMmFile({ dataDir, mmUrl, token, hasSession = Boolean(token), meUserId = '', sessionEpoch = 0,
  fileId, variant = 'full', fetchImpl = globalThis.fetch, now = Date.now(), ttlMs = Number(process.env.MM_FILE_TTL_MS) || AVATAR_DEFAULT_TTL_MS,
} = {}) {
  const id = assertSafeFileId(fileId);
  if (!hasSession || !str(token)) throw fail(401, 'FILE_UNAUTHORIZED', 'Требуется активная сессия Mattermost');
  const origin = assertSafeMmOrigin(mmUrl);
  if (!['full', 'thumbnail'].includes(variant)) throw fail(400, 'FILE_BAD_VARIANT', 'Некорректный вариант файла');
  const sessionScope = hash(`${str(meUserId)}\0${String(sessionEpoch ?? 0)}\0${str(token)}`);
  const key = hash(`${origin}\0${sessionScope}\0${id}\0${variant}`);
  const inflightKey = `${path.resolve(dataDir)}\0${origin}\0${sessionScope}\0${id}\0${variant}`;
  const files = cachePaths(dataDir, key);
  if (inflight.has(inflightKey)) return inflight.get(inflightKey);
  const job = load({ files, dataDir, origin, id, variant, token, fetchImpl, now, ttlMs }).finally(() => inflight.delete(inflightKey));
  inflight.set(inflightKey, job);
  return job;
}
