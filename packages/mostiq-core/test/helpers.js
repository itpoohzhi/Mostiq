// Вспомогательные функции тестов: временные каталоги в /tmp, фикстуры, HTTP-клиент, SSE-клиент.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { openDatabase } from '../src/db.js';
import { ingestBundle } from '../src/ingest.js';

export const T0 = 1_700_000_000_000;

export function tmpDataDir(prefix = 'mm-core-test-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

export function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true });
}

export function testDb() {
  const dir = tmpDataDir();
  const { db, file } = openDatabase({ dataDir: dir });
  return { db, dir, file, close: () => { db.close(); cleanup(dir); } };
}

export function fixtureBundle() {
  return {
    meId: 'u_me',
    users: [
      { id: 'u_me', username: 'me', first_name: 'Я', last_name: 'Сам' },
      { id: 'u_anna', username: 'anna', first_name: 'Анна', last_name: 'Иванова' },
      { id: 'u_bob', username: 'bob' },
    ],
    channels: [
      { id: 'c_dev', type: 'O', name: 'dev', display_name: 'Разработка' },
      { id: 'c_dm', type: 'D', name: 'u_me__u_anna' },
      { id: 'c_dm2', type: 'D', name: 'u_bob__u_me' },
    ],
    posts: [
      { id: 'p1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0, message: 'Падает сборка на этапе линковки' },
      { id: 'p2', root_id: 'p1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 30_000, message: 'логи приложил' },
      { id: 'p3', root_id: 'p1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 60_000, message: 'и ещё дамп памяти' },
      { id: 'p4', root_id: 'p1', channel_id: 'c_dev', user_id: 'u_bob', create_at: T0 + 200_000, message: 'попробуй очистить кэш сборки' },
      { id: 'p5', root_id: 'p1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 400_000, message: 'не помогло @me' },
      { id: 'p6', channel_id: 'c_dm', user_id: 'u_anna', create_at: T0 + 500_000, message: 'привет, посмотри PR' },
      { id: 'p7', channel_id: 'c_dev', user_id: 'u_bob', create_at: T0 + 600_000, message: 'Релиз 2.4 готов' },
    ],
    threads: [],
  };
}

export function seededDb() {
  const ctx = testDb();
  const stats = ingestBundle(ctx.db, fixtureBundle(), { now: T0 + 1_000_000 });
  return { ...ctx, stats };
}

export function jsonFetch(handler) {
  return async (url, init) => {
    const payload = handler(url, init);
    return { ok: true, status: 200, async json() { return payload; } };
  };
}

export function llmReply(obj) {
  return jsonFetch(() => ({ model: 'local-test', choices: [{ message: { content: JSON.stringify(obj) } }] }));
}

export async function api(base, token, pathname, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

export function openSse(base, token) {
  const url = new URL(`${base}/events/stream`);
  const state = { text: '', status: 0 };
  const req = http.request({
    hostname: url.hostname, port: url.port, path: url.pathname, method: 'GET',
    headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
  }, (res) => {
    state.status = res.statusCode;
    res.setEncoding('utf8');
    res.on('data', (chunk) => { state.text += chunk; });
  });
  req.end();
  state.waitFor = async (needle, timeoutMs = 5000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (state.text.includes(needle)) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return false;
  };
  state.close = () => { try { req.destroy(); } catch { /* уже закрыт */ } };
  return state;
}
