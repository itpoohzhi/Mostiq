// HTTP-контракты presence и безопасный прокси иконок/аватаров; согласие проверяет общий guard Mattermost.
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { createPresenceService, PRESENCE_BATCH_MAX } from './mm-presence.js';
import { PRESENCE_STATUSES } from './mm-presence-normalize.js';
import { assertConfirmedMmWrite } from './mm-ro.js';
import { getMmAvatar, assertSafeAvatarUserId, AVATAR_CONTENT_TYPES } from './mm-avatar.js';
import { getMmFile, assertSafeFileId } from './mm-files.js';
import { readMeUserId, readSessionEpoch } from './identity.js';
import { getMmSession, assertSafeMmUrl } from './mm-session.js';
import { readSecretFile } from './secret-store.js';
import { fail } from './util.js';

export const PRESENCE_ROUTES = [
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?presence\/me$/, name: 'getMyPresence' },
  { method: 'PUT', pattern: /^\/api\/(?:v1\/)?presence\/me\/custom$/, name: 'setMyCustomPresence' },
  { method: 'DELETE', pattern: /^\/api\/(?:v1\/)?presence\/me\/custom$/, name: 'clearMyCustomPresence' },
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?files\/([^/]+)$/, name: 'mmFile' },
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?files\/([^/]+)\/thumbnail$/, name: 'mmFileThumbnail' },
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?presence$/, name: 'presence' },
  { method: 'PUT', pattern: /^\/api\/(?:v1\/)?presence\/me$/, name: 'setMyPresence' },
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?users\/([^/]+)\/avatar$/, name: 'userAvatar' },
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?media\/proxy-icon$/, name: 'proxyIcon' },
];

const PROXY_ICON_TIMEOUT_MS = 5000;
const PROXY_ICON_MAX_BYTES = 2 * 1024 * 1024;

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inIpv4Cidr(ipInt, baseStr, prefix) {
  const baseInt = ipv4ToInt(baseStr);
  if (baseInt === null) return false;
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

const BLOCKED_IPV4_CIDRS = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

// Разбор валидного IPv6 (после net.isIP) в 128-битный BigInt; поддерживает «::» и хвост IPv4.
function ipv6ToBigInt(ip) {
  let text = ip;
  const lastColon = text.lastIndexOf(':');
  if (text.includes('.')) {
    const v4 = ipv4ToInt(text.slice(lastColon + 1));
    if (v4 === null) return null;
    text = `${text.slice(0, lastColon + 1)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.length !== 8) return null;
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = (value << 16n) | BigInt(parseInt(g, 16));
  }
  return value;
}

// Заблокированные IPv6-диапазоны: [база, длина префикса].
const BLOCKED_IPV6_CIDRS = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::', 96], // IPv4-compatible (устаревший ::/96, включает ::a.b.c.d)
  ['::ffff:0:0', 96], // IPv4-mapped
  ['64:ff9b::', 96], // NAT64
  ['100::', 64], // discard-only
  ['2001:db8::', 32], // documentation
  ['fc00::', 7], // ULA
  ['fe80::', 10], // link-local
  ['fec0::', 10], // deprecated site-local
  ['ff00::', 8], // multicast
].map(([base, prefix]) => {
  const shift = BigInt(128 - prefix);
  return { net: ipv6ToBigInt(base) >> shift, shift };
});

export function isBlockedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().split('%')[0];
  const ver = net.isIP(ip);
  if (ver === 4) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) return true;
    return BLOCKED_IPV4_CIDRS.some(([base, prefix]) => inIpv4Cidr(ipInt, base, prefix));
  }
  if (ver === 6) {
    const value = ipv6ToBigInt(ip);
    if (value === null) return true; // fail-closed
    return BLOCKED_IPV6_CIDRS.some(({ net: n, shift }) => (value >> shift) === n);
  }
  return true;
}

function isAllowedRasterImageType(contentType) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!ct.startsWith('image/')) return false;
  if (ct.includes('svg')) return false;
  return true;
}

async function fetchPinnedHttpsIcon(parsedUrl, { dnsLookup, httpsRequest }) {
  const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, '');
  let records;
  if (net.isIP(hostname)) {
    if (isBlockedIp(hostname)) throw fail(403, 'PROXY_ICON_FORBIDDEN_IP', 'Запрещённый IP-адрес');
    records = [{ address: hostname, family: net.isIP(hostname) }];
  } else {
    const resolved = await dnsLookup(hostname, { all: true });
    records = Array.isArray(resolved) ? resolved : [resolved];
    if (!records.length) throw fail(502, 'PROXY_ICON_DNS_EMPTY', 'DNS не вернул адресов');
    for (const rec of records) {
      if (!rec?.address || isBlockedIp(rec.address)) {
        throw fail(403, 'PROXY_ICON_FORBIDDEN_IP', 'Запрещённый IP-адрес');
      }
    }
  }
  const pinned = records[0];
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };
    const req = httpsRequest({
      hostname,
      port: parsedUrl.port ? Number(parsedUrl.port) : 443,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: 'GET',
      servername: net.isIP(hostname) ? undefined : hostname,
      lookup: (_host, _opts, cb) => cb(null, pinned.address, pinned.family || (net.isIP(pinned.address) === 6 ? 6 : 4)),
      headers: { accept: 'image/*' },
    }, (res) => {
      const code = Number(res.statusCode || 0);
      if (code >= 300 && code < 400) {
        res.resume();
        req.destroy();
        return finish(fail(403, 'PROXY_ICON_REDIRECT_FORBIDDEN', 'Редиректы запрещены'));
      }
      if (code !== 200) {
        res.resume();
        return finish(fail(502, 'PROXY_ICON_UPSTREAM_ERROR', `Upstream вернул статус ${code}`));
      }
      const ct = String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!isAllowedRasterImageType(ct)) {
        res.resume();
        return finish(fail(415, 'PROXY_ICON_BAD_CONTENT_TYPE', 'Разрешены только растровые изображения'));
      }
      const len = Number(res.headers['content-length'] || 0);
      if (Number.isFinite(len) && len > PROXY_ICON_MAX_BYTES) {
        res.resume();
        req.destroy();
        return finish(fail(413, 'PROXY_ICON_TOO_LARGE', 'Размер иконки превышает 2 MiB'));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > PROXY_ICON_MAX_BYTES) {
          req.destroy();
          return finish(fail(413, 'PROXY_ICON_TOO_LARGE', 'Размер иконки превышает 2 MiB'));
        }
        chunks.push(chunk);
      });
      res.on('end', () => finish(null, { buffer: Buffer.concat(chunks), contentType: ct }));
      res.on('error', (err) => finish(fail(502, 'PROXY_ICON_STREAM_ERROR', err?.message || 'Ошибка чтения ответа')));
    });
    req.setTimeout(PROXY_ICON_TIMEOUT_MS, () => {
      req.destroy();
      finish(fail(504, 'PROXY_ICON_TIMEOUT', 'Таймаут загрузки иконки'));
    });
    req.on('error', (err) => finish(fail(502, 'PROXY_ICON_NETWORK_ERROR', err?.message || 'Ошибка сети')));
    req.end();
  });
}

export function registerPresenceRoutes(deps) {
  const { db, dataDir } = deps;
  const presence = createPresenceService({ ...deps, fetchImpl: deps.fetchImpl || globalThis.fetch });
  const customPresence = async (body = {}, method) => {
    const origin = assertSafeMmUrl(getMmSession(db, dataDir).mm_url);
    if (!body.confirm_token || body.confirmed !== true) throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Нужно IPC-подтверждение статуса');
    assertConfirmedMmWrite(`${origin}/api/v4/users/me/status/custom`, {
      ...body, method, scope: 'presence', allowedOrigin: origin, status: body.status === 'custom_delete' && method === 'DELETE' ? 'custom_delete' : 'custom',
    });
    return { status: 200, body: await presence.setMyCustomStatus({ customStatus: method === 'DELETE' ? null : body.customStatus ?? body.custom_status ?? body }) };
  };
  const fileResponse = async (params, variant) => {
    let id;
    try { id = decodeURIComponent(params[0]); } catch { throw fail(400, 'FILE_BAD_ID', 'Некорректный идентификатор файла'); }
    assertSafeFileId(id);
    const session = dataDir ? getMmSession(db, dataDir) : { has_session: false };
    const file = await getMmFile({ dataDir, fileId: id, variant, mmUrl: session.mm_url,
      hasSession: session.has_session, token: session.has_session ? readSecretFile(dataDir, 'mm-session-token') : '',
      meUserId: readMeUserId(db) || '', sessionEpoch: readSessionEpoch(db), fetchImpl: deps.fetchImpl || globalThis.fetch,
    });
    return { status: 200, body: file.buffer, headers: file.headers };
  };
  return {
    getMyPresence: async () => ({ status: 200, body: await presence.getMyStatus() }),
    setMyCustomPresence: ({ body }) => customPresence(body, 'PUT'),
    clearMyCustomPresence: ({ body }) => customPresence(body, 'DELETE'),
    mmFile: ({ params }) => fileResponse(params, 'full'),
    mmFileThumbnail: ({ params }) => fileResponse(params, 'thumbnail'),
    presence: async ({ query }) => {
      const ids = (query.get('userIds') || '').split(',');
      if (query.getAll('userIds').length !== 1 || ids.length > PRESENCE_BATCH_MAX) {
        throw fail(400, 'INVALID_USER_IDS', 'Нужен один допустимый батч id пользователей');
      }
      const rows = await presence.getPresence(ids);
      const statuses = Object.fromEntries(rows.map((row) => [row.user_id, {
        status: row.status, customStatus: row.custom_status,
      }]));
      return { status: 200, body: { statuses } };
    },
    setMyPresence: async ({ body = {} }) => {
      if (!PRESENCE_STATUSES.includes(body?.status)) {
        throw fail(400, 'INVALID_PRESENCE_STATUS', 'Статус должен быть online|away|dnd|offline');
      }
      // Подтверждение привязано к выбранному status; customStatus меняется отдельным роутом.
      if (!body.confirm_token || body.confirmed !== true) {
        throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Нужно действующее IPC-подтверждение статуса');
      }
      const session = getMmSession(db, dataDir);
      const origin = assertSafeMmUrl(session.mm_url);
      assertConfirmedMmWrite(`${origin}/api/v4/users/me/status`, {
        method: 'PUT', scope: 'presence', allowedOrigin: origin,
        confirmed: body.confirmed, status: body.status, ts: body.ts,
        nonce: body.nonce, confirm_token: body.confirm_token,
      });
      return { status: 200, body: await presence.setMyStatus({ status: body.status, dnd_end_time: body.dnd_end_time }) };
    },
    userAvatar: async ({ params }) => {
      let id;
      try { id = decodeURIComponent(params[0]); }
      catch { throw fail(400, 'AVATAR_BAD_USER_ID', 'Некорректный идентификатор пользователя'); }
      assertSafeAvatarUserId(id);
      const session = getMmSession(db, dataDir);
      const avatar = await getMmAvatar({
        dataDir, userId: id, mmUrl: session.mm_url,
        token: session.has_session ? readSecretFile(dataDir, 'mm-session-token') : '',
        fetchImpl: deps.fetchImpl || globalThis.fetch,
      });
      if (!avatar.ok) throw fail(avatar.status, avatar.code, 'Аватар недоступен');
      if (!AVATAR_CONTENT_TYPES.includes(avatar.contentType) || !Buffer.isBuffer(avatar.buffer)) {
        throw fail(502, 'AVATAR_BAD_CONTENT_TYPE', 'Недопустимый формат аватара');
      }
      return { status: 200, body: avatar.buffer, headers: {
        'content-type': avatar.contentType, 'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      } };
    },
    proxyIcon: async ({ query }) => {
      const rawUrl = String(query.get('url') || '').trim();
      let parsed;
      try {
        parsed = new URL(rawUrl);
      } catch {
        throw fail(400, 'PROXY_ICON_BAD_URL', 'Некорректный URL иконки');
      }
      if (parsed.protocol !== 'https:') {
        throw fail(400, 'PROXY_ICON_BAD_URL', 'Разрешён только протокол https:');
      }
      const dnsLookup = deps.dnsLookup || dns.promises.lookup;
      const httpsRequest = deps.httpsRequest || https.request;
      const icon = await fetchPinnedHttpsIcon(parsed, { dnsLookup, httpsRequest });
      return {
        status: 200,
        body: icon.buffer,
        headers: {
          'content-type': icon.contentType,
          'cache-control': 'private, max-age=300',
          'x-content-type-options': 'nosniff',
        },
      };
    },
  };
}
