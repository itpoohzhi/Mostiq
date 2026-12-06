import * as dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { isIP } from 'node:net';
import tls from 'node:tls';
import { fail, str, num } from './util.js';

export const GITLAB_HOST = 'gl.eye.sbdv.ru';
// Политика разрешает /v1/embeddings и /v1/models на проверенном LLM base URL.
export const GIGAGATEWAY_HOST = 'gigagateway.eye.salute.ru';

function loadTrustedCaPool({ includeRuCa = false } = {}) {
  const candidates = [
    process.env.MM_LLM_CA_FILE,
    process.env.SSL_CERT_FILE,
    includeRuCa ? path.join(os.homedir(), '.config', 'sber-vpn', 'ru-trusted-ca.pem') : null,
  ].filter(Boolean);
  if (!candidates.length) return null;
  const extras = [];
  for (const file of candidates) {
    try {
      const pem = fs.readFileSync(file, 'utf8').trim();
      if (pem) extras.push(pem);
    } catch { /* опциональный корпоративный CA */ }
  }
  return extras.length ? [...tls.rootCertificates, ...extras] : null;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function hostName(value) {
  return str(value).toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
}

export function isGigaGatewayUrl(rawUrl = '') {
  try {
    const parsed = new URL(String(rawUrl));
    return parsed.protocol === 'https:' && hostName(parsed.hostname) === GIGAGATEWAY_HOST;
  } catch {
    return false;
  }
}

function ipv4Parts(address) {
  if (isIP(address) !== 4) return null;
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n)) ? parts : null;
}

export function extractMappedIpv4(value) {
  if (!value.startsWith('::ffff:')) return null;
  const tail = value.slice('::ffff:'.length);
  if (isIP(tail) === 4) return tail;
  const hex = tail.split(':');
  if (hex.length === 2 && hex.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
    const hi = Number.parseInt(hex[0], 16);
    const lo = Number.parseInt(hex[1], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

export function isLoopbackAddress(address) {
  const value = hostName(address);
  if (LOOPBACK_HOSTS.has(value)) return true;
  const mapped = extractMappedIpv4(value);
  if (mapped) return isLoopbackAddress(mapped);
  const parts = ipv4Parts(value);
  return !!parts && parts[0] === 127;
}

function isBlockedAddress(address) {
  const value = hostName(address);
  const v4 = ipv4Parts(value);
  if (v4) {
    const [a, b, c] = v4;
    if (a === 0 || a === 10 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    return false;
  }
  if (isIP(value) !== 6) return false;
  if (value === '::') return true;
  if (value.startsWith('::ffff:')) {
    const mapped = extractMappedIpv4(value);
    if (!mapped) return true;
    return !isLoopbackAddress(mapped) || isBlockedAddress(mapped);
  }
  if (value.startsWith('64:ff9b:') || value.startsWith('2002:') || value.startsWith('2001:0:') || value === '2001::' || value.startsWith('100:')) {
    return true;
  }
  const first = Number.parseInt(value.split(':')[0] || '0', 16);
  return (first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0 || (first & 0xfe00) === 0xfc00 || (first & 0xff00) === 0xff00;
}

export function assertSafeLlmUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw fail(400, 'LLM_BAD_URL', `Некорректный URL LLM: ${raw}`);
  }
  if (!url.hostname || url.username || url.password) {
    throw fail(400, 'LLM_UNSAFE_URL', 'URL LLM не должен содержать credentials');
  }
  const hostname = hostName(url.hostname);
  const loopback = LOOPBACK_HOSTS.has(hostname) || isLoopbackAddress(hostname);
  if (url.protocol === 'http:' && !loopback) {
    throw fail(400, 'LLM_HTTP_EXTERNAL', 'HTTP разрешён только для loopback LLM');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw fail(400, 'LLM_BAD_PROTOCOL', 'Разрешены только http и https');
  }
  if (isBlockedAddress(hostname) && !loopback) {
    throw fail(400, 'LLM_BLOCKED_HOST', `Заблокирован адрес LLM: ${hostname}`);
  }
  return url;
}

function lookupAddresses(hostname, lookupImpl) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error, address) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(address);
    };
    try {
      const result = lookupImpl(hostname, { all: true }, done);
      if (result && typeof result.then === 'function') {
        result.then((value) => done(null, value), done);
      } else if (result !== undefined && lookupImpl !== dns.lookup) {
        done(null, result);
      }
    } catch (error) {
      done(error);
    }
  });
}

export async function resolveAndCheckHost(hostname, { lookupImpl = dns.lookup } = {}) {
  const host = hostName(hostname);
  const hostIsLoopback = isLoopbackAddress(host);
  if (isBlockedAddress(host) && !hostIsLoopback) {
    throw fail(400, 'LLM_BLOCKED_HOST', `Заблокирован адрес LLM: ${host}`);
  }
  let resolved;
  try {
    resolved = await lookupAddresses(host, lookupImpl);
  } catch {
    throw fail(502, 'LLM_DNS_FAILED', `Не удалось разрешить host LLM: ${host}`);
  }
  const records = Array.isArray(resolved) ? resolved : [resolved];
  const addresses = records.map((item) => (
    typeof item === 'string' ? item : item && item.address
  )).filter(Boolean);
  if (!addresses.length) throw fail(502, 'LLM_DNS_EMPTY', `Пустой DNS-ответ для ${host}`);
  for (const address of addresses) {
    const addrIsLoopback = isLoopbackAddress(address);
    if (hostIsLoopback && !addrIsLoopback) {
      throw fail(400, 'LLM_BLOCKED_HOST', `Loopback host разрешился во внешний адрес: ${address}`);
    }
    if (isBlockedAddress(address) || (addrIsLoopback && !hostIsLoopback)) {
      throw fail(400, 'LLM_BLOCKED_HOST', `Заблокирован адрес LLM: ${address}`);
    }
  }
  return { hostname: host, addresses };
}

const MAX_LLM_RESPONSE_BYTES = 10 * 1024 * 1024;

function pinnedFetch(url, pinnedIp, init, signal, onActivity) {
  const transport = url.protocol === 'https:' ? https : http;
  const family = isIP(pinnedIp) === 6 ? 6 : 4;
  const pinnedLookup = (_host, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (opts && typeof opts === 'object' && opts.all) {
      return callback(null, [{ address: pinnedIp, family }]);
    }
    return callback(null, pinnedIp, family);
  };
  return new Promise((resolve, reject) => {
    const ca = url.protocol === 'https:' ? loadTrustedCaPool({ includeRuCa: isGigaGatewayUrl(url.toString()) || url.hostname === GITLAB_HOST }) : null;
    const agent = url.protocol === 'https:'
      ? new https.Agent({ keepAlive: false, ...(ca ? { ca } : {}) })
      : new http.Agent({ keepAlive: false });
    const req = transport.request(url, {
      method: init.method || 'GET',
      headers: init.headers || {},
      agent,
      lookup: pinnedLookup,
      signal,
    }, (res) => {
      onActivity?.();
      if (res.statusCode >= 300 && res.statusCode < 400 && res.statusCode !== 304) {
        res.resume();
        return reject(fail(400, 'LLM_REDIRECT_BLOCKED', 'Редиректы для LLM запрещены'));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        onActivity?.();
        total += c.length;
        if (total > MAX_LLM_RESPONSE_BYTES) {
          req.destroy(fail(502, 'LLM_RESPONSE_TOO_LARGE', 'Ответ LLM превышает лимит 10 МБ'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => {
        const status = res.statusCode >= 200 && res.statusCode <= 599 ? res.statusCode : 502;
        const body = status === 204 || status === 205 || status === 304 ? null : Buffer.concat(chunks);
        resolve(new Response(body, { status, headers: res.headers }));
      });
    });
    req.on('error', reject);
    if (init.body !== undefined && init.body !== null) req.write(init.body);
    req.end();
  });
}

export async function safeLlmFetch(
  rawUrl,
  init = {},
  { fetchImpl = globalThis.fetch, lookupImpl = dns.lookup, timeoutMs = 60000 } = {},
) {
  const url = assertSafeLlmUrl(rawUrl);
  if (init.rejectUnauthorized === false
      || (init.agent && init.agent.rejectUnauthorized === false)) {
    throw fail(400, 'LLM_TLS_INSECURE', 'Отключение проверки TLS запрещено');
  }
  const { addresses } = await resolveAndCheckHost(url.hostname, { lookupImpl });
  const pinnedIp = addresses[0];
  if (typeof fetchImpl !== 'function') throw fail(500, 'LLM_NO_FETCH', 'Нет доступного fetch');

  const idleMs = num(timeoutMs, 60000);
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
  const resetTimer = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, idleMs);
    if (typeof timer.unref === 'function') timer.unref();
  };
  const onExternalAbort = () => controller.abort();
  if (init.signal) {
    if (init.signal.aborted) controller.abort();
    else init.signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  resetTimer();
  try {
    if (fetchImpl === globalThis.fetch) {
      return await pinnedFetch(url, pinnedIp, init, controller.signal, resetTimer);
    }
    return await fetchImpl(url.toString(), {
      ...init,
      redirect: 'error',
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut && (err?.name === 'AbortError' || err?.code === 'ABORT_ERR')) {
      throw fail(504, 'LLM_TIMEOUT', `Превышено время ожидания ответа LLM (${idleMs} мс)`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (init.signal) init.signal.removeEventListener('abort', onExternalAbort);
  }
}
