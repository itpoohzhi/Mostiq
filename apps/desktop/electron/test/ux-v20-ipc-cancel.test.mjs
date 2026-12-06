// UX-v20 REQ-02: отмена запросов рендерера через IPC (requestId → AbortController в Main) и узкий allowlist preload.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHANNELS, MAX_ACTIVE_REQUESTS, REQUEST_ID_RE, registerIpc } from '../ipc.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const abortError = () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
const ID = (n) => `req-${String(n).padStart(4, '0')}`;
const sender = (id) => {
  const once = new Map();
  return { id, once: (name, cb) => once.set(name, cb), emit: (name) => once.get(name)?.(), hooks: once };
};

function fixture() {
  const handlers = new Map();
  const calls = [];
  const client = {
    request: (path, init) => new Promise((resolveReq, rejectReq) => {
      const call = { path, ...init, resolveReq };
      calls.push(call);
      init.signal?.addEventListener('abort', () => rejectReq(abortError()), { once: true });
    }),
  };
  registerIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    isTrustedSender: (event) => event?.trusted === true,
    client,
    env: {},
  });
  const ev = (webContentsId = 1) => ({ trusted: true, sender: sender(webContentsId) });
  return {
    calls,
    request: (event, payload) => handlers.get(CHANNELS.request)(event, { path: '/search?q=abc', method: 'GET', ...payload }),
    cancel: (event, requestId) => handlers.get(CHANNELS.cancelRequest)(event, { requestId }),
    raw: (name, event, payload) => handlers.get(name)(event, payload),
    ev,
  };
}

test('cancelRequest абортит fetch к Core, request отклоняется AbortError, повторная отмена — ok:false', async () => {
  const f = fixture();
  const event = f.ev();
  const pending = f.request(event, { requestId: ID(1) });
  assert.ok(f.calls[0].signal instanceof AbortSignal);
  assert.equal(f.calls[0].signal.aborted, false);
  assert.deepEqual(await f.cancel(event, ID(1)), { ok: true });
  await assert.rejects(pending, (err) => err.name === 'AbortError');
  assert.equal(f.calls[0].signal.aborted, true);
  assert.deepEqual(await f.cancel(event, ID(1)), { ok: false });
});

test('отмена привязана к webContentsId: чужой renderer не может отменить запрос', async () => {
  const f = fixture();
  const owner = f.ev(1);
  const pending = f.request(owner, { requestId: ID(2) });
  assert.deepEqual(await f.cancel(f.ev(2), ID(2)), { ok: false });
  assert.equal(f.calls[0].signal.aborted, false);
  assert.deepEqual(await f.cancel(owner, ID(2)), { ok: true });
  await assert.rejects(pending, (err) => err.name === 'AbortError');
});

test('недоверенный отправитель не может ни запросить, ни отменить', () => {
  const f = fixture();
  assert.throws(() => f.cancel({ trusted: false, sender: sender(1) }, ID(3)), /Недоверенный/);
  assert.throws(() => f.request({ trusted: false, sender: sender(1) }, { requestId: ID(3) }), /Недоверенный/);
  assert.equal(f.calls.length, 0);
});

test('requestId проверяется ^[A-Za-z0-9_-]{8,64}$: невалидный не отслеживается и не отменяется', async () => {
  assert.equal(REQUEST_ID_RE.source, '^[A-Za-z0-9_-]{8,64}$');
  const f = fixture();
  const event = f.ev();
  for (const bad of ['short', 'has space!!', 'x'.repeat(65), '../../etc', 42, null]) {
    const pending = f.request(event, { requestId: bad });
    const call = f.calls.at(-1);
    assert.equal(call.signal, undefined, `без сигнала для ${String(bad)}`);
    call.resolveReq({ ok: true });
    await pending;
    assert.deepEqual(await f.cancel(event, bad), { ok: false });
  }
});

test('не более 32 активных запросов; дубликат requestId отклоняется; завершение освобождает слот (finally)', async () => {
  const f = fixture();
  const event = f.ev();
  const pendings = [];
  for (let i = 0; i < MAX_ACTIVE_REQUESTS; i += 1) {
    const p = f.request(event, { requestId: ID(100 + i) });
    p.catch(() => {}); // отмена ниже отклоняет запросы — без unhandledRejection
    pendings.push(p);
  }
  assert.throws(() => f.request(event, { requestId: ID(999) }), /Слишком много/);
  assert.throws(() => f.request(event, { requestId: ID(100) }), /Дублирующийся/);
  f.calls[0].resolveReq({ ok: true });
  await pendings[0];
  const again = f.request(event, { requestId: ID(999) }); // слот освобождён в finally
  assert.deepEqual(await f.cancel(event, ID(100)), { ok: false }); // завершённый уже не отменяется
  f.calls.at(-1).resolveReq({ ok: true });
  await again;
  for (let i = 1; i < MAX_ACTIVE_REQUESTS; i += 1) await f.cancel(event, ID(100 + i));
  await Promise.allSettled(pendings);
});

test("sender.once('destroyed') абортит все запросы закрытого окна и не держит чужие", async () => {
  const f = fixture();
  const closing = f.ev(7);
  const other = f.ev(8);
  const a = f.request(closing, { requestId: ID(21) });
  const b = f.request(closing, { requestId: ID(22) });
  const c = f.request(other, { requestId: ID(23) });
  assert.equal(closing.sender.hooks.size, 1, 'один слушатель destroyed на окно, а не на каждый запрос');
  closing.sender.emit('destroyed');
  await assert.rejects(a, (err) => err.name === 'AbortError');
  await assert.rejects(b, (err) => err.name === 'AbortError');
  assert.equal(f.calls[2].signal.aborted, false);
  assert.deepEqual(await f.cancel(other, ID(23)), { ok: true });
  await assert.rejects(c, (err) => err.name === 'AbortError');
});

function loadPreload() {
  const code = readFileSync(resolve(HERE, '../preload.cjs'), 'utf8');
  const exposed = new Map();
  const invoke = (channel, payload) => Promise.resolve({ channel, payload });
  const stub = {
    contextBridge: { exposeInMainWorld: (name, api) => exposed.set(name, api) },
    ipcRenderer: { invoke, on() {}, removeListener() {} },
  };
  const mod = { exports: {} };
  // Тот же realm (new Function, как в electron-security.test.ts), иначе deepEqual падает на чужих прототипах.
  new Function('require', 'module', 'exports', code)((id) => {
    if (id === 'electron') return stub;
    throw new Error(`Unexpected require: ${id}`);
  }, mod, mod.exports);
  return { exposed, code };
}

test('preload: allowlist mmApi.cancelRequest + requestId проходят только в безопасном формате; сырой ipcRenderer не экспортируется', async () => {
  const { exposed, code } = loadPreload();
  const mmApi = exposed.get('mmApi');
  assert.equal(typeof mmApi.cancelRequest, 'function');
  assert.ok(code.includes(`'${CHANNELS.cancelRequest}'`), 'канал отмены совпадает с ipc.mjs');
  assert.ok(!exposed.has('ipcRenderer'));
  for (const api of exposed.values()) assert.ok(!Object.keys(api).includes('ipcRenderer'));
  const ok = await mmApi.request('/search?q=a', { method: 'GET', requestId: ID(5), signal: { fake: true } });
  assert.equal(ok.channel, CHANNELS.request);
  assert.equal(ok.payload.requestId, ID(5));
  assert.ok(!('signal' in ok.payload), 'AbortSignal через IPC не передаётся');
  const bad = await mmApi.request('/search?q=a', { requestId: '../nope' });
  assert.ok(!('requestId' in bad.payload));
  assert.deepEqual(await mmApi.cancelRequest(ID(5)), { channel: CHANNELS.cancelRequest, payload: { requestId: ID(5) } });
  assert.deepEqual((await mmApi.cancelRequest('bad id')).payload, { requestId: '' });
});
