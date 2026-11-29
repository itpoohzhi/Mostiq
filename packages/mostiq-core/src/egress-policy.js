import * as dns from 'node:dns';
import { isIP } from 'node:net';
import { fail, str, num } from './util.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function hostName(value) {
  return str(value).toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
}

function ipv4Parts(address) {
  if (isIP(address) !== 4) return null;
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n)) ? parts : null;
}

function isLoopbackAddress(address) {
  const value = hostName(address);
  if (LOOPBACK_HOSTS.has(value)) return true;
  const parts = ipv4Parts(value);
  return !!parts && parts[0] === 127;
}

function isBlockedAddress(address) {
  const value = hostName(address);
  const v4 = ipv4Parts(value);
  if (v4) {
    if (v4[0] === 0) return true;
    if (v4[0] === 169 && v4[1] === 254) return true;
    if (v4[0] === 169 && v4[1] === 254 && v4[2] === 169 && v4[3] === 254) return true;
    return false;
  }
  if (isIP(value) !== 6) return false;
  if (value === '::') return true;
  if (value.startsWith('::ffff:')) {
    const mapped = value.slice('::ffff:'.length);
    return !isLoopbackAddress(mapped);
  }
  const first = Number.parseInt(value.split(':')[0] || '0', 16);
  return (first & 0xffc0) === 0xfe80;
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
  if (isBlockedAddress(host) && !isLoopbackAddress(host)) {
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
    if (isBlockedAddress(address) && !isLoopbackAddress(address)) {
      throw fail(400, 'LLM_BLOCKED_HOST', `Заблокирован адрес LLM: ${address}`);
    }
  }
  return { hostname: host, addresses };
}

export async function safeLlmFetch(
  rawUrl,
  init = {},
  { fetchImpl = globalThis.fetch, lookupImpl = dns.lookup, timeoutMs = 20000 } = {},
) {
  const url = assertSafeLlmUrl(rawUrl);
  if (init.rejectUnauthorized === false
      || (init.agent && init.agent.rejectUnauthorized === false)) {
    throw fail(400, 'LLM_TLS_INSECURE', 'Отключение проверки TLS запрещено');
  }
  await resolveAndCheckHost(url.hostname, { lookupImpl });
  if (typeof fetchImpl !== 'function') throw fail(500, 'LLM_NO_FETCH', 'Нет доступного fetch');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), num(timeoutMs, 20000));
  try {
    return await fetchImpl(url.toString(), {
      ...init,
      redirect: 'error',
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}
