import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import * as security from './security.mjs';
import { CHANNELS, registerIpc } from './ipc.mjs';

// W0-06 → W2-16: контракт будущего gate. ts — Unix time в миллисекундах;
// confirm_token — hex HMAC-SHA256 строки `${status}:${ts}:${nonce}`.
// signStatusConsent(secret, fields) и verifyStatusConsent(secret, fields, now)
// — чистые экспортируемые политики security.mjs; verify возвращает boolean.
const SECRET = 'w0-06-test-secret-only';
const TTL = 60_000; // Требование карточки: 60 секунд.
const NOW = 1_800_000_000_000;
const STATUSES = ['online', 'away', 'dnd', 'offline'];
const signature = ({ status, ts, nonce }, secret = SECRET) =>
  createHmac('sha256', secret).update(`${status}:${ts}:${nonce}`).digest('hex');

function fixture({ confirmed = true } = {}) {
  const handlers = new Map();
  const calls = [];
  const dialogs = [];
  let secretReads = 0;
  const env = {};
  Object.defineProperty(env, 'MM_SEND_IPC_SECRET', {
    get() { secretReads += 1; return SECRET; },
  });
  registerIpc({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    isTrustedSender: (event) => event?.trusted === true,
    client: { request: async (path, init) => {
      calls.push({ path, ...init });
      // Даже ответ Core не должен протащить секретные поля в renderer.
      return { ok: true, status: init.body.status,
        confirm_token: init.body.confirm_token, MM_SEND_IPC_SECRET: SECRET };
    } },
    confirmSendDialog: async (options) => { dialogs.push(options); return confirmed; },
    env,
  });
  assert.equal(typeof CHANNELS.setMyStatus, 'string', 'W2-16: CHANNELS.setMyStatus отсутствует');
  const handler = handlers.get(CHANNELS.setMyStatus);
  assert.equal(typeof handler, 'function', 'W2-16: setMyStatus handler отсутствует');
  return {
    calls, dialogs,
    secretReads: () => secretReads,
    invoke: (payload, trusted = true) => Promise.resolve().then(() => handler({ trusted }, payload)),
  };
}

function assertNoSecrets(value, token) {
  const serialized = JSON.stringify(value);
  assert.equal(typeof serialized, 'string');
  assert.ok(!serialized.includes(SECRET));
  assert.ok(!serialized.includes('MM_SEND_IPC_SECRET'));
  assert.ok(!serialized.includes('confirm_token'));
  if (token) assert.ok(!serialized.includes(token));
}

test('setMyStatus: недоверенный sender отклоняется до диалога и подписи', async () => {
  const f = fixture();
  await assert.rejects(f.invoke({ status: 'online' }, false), /Недоверенный|untrusted/i);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.dialogs, []);
  assert.equal(f.secretReads(), 0);
});

test('setMyStatus: значения вне allowlist отклоняются без побочных эффектов', async (t) => {
  for (const status of ['busy', 'ONLINE', '', null, undefined, 1, {}, ['online']]) {
    await t.test(JSON.stringify(status) ?? 'undefined', async () => {
      const f = fixture();
      const outcome = await f.invoke({ status }).then(
        (result) => ({ result }), (error) => ({ error }),
      );
      if (outcome.error) assert.match(outcome.error.message, /status|статус/i);
      else assert.equal(outcome.result?.ok, false);
      assert.deepEqual(f.calls, []);
      assert.deepEqual(f.dialogs, []);
      assert.equal(f.secretReads(), 0);
    });
  }
});

test('setMyStatus: отмена не читает ключ, не подписывает и не вызывает PUT', async () => {
  const f = fixture({ confirmed: false });
  const result = await f.invoke({ status: 'away' });
  assert.equal(f.dialogs.length, 1);
  assert.equal(result.cancelled, true);
  assert.deepEqual(f.calls, []);
  assert.equal(f.secretReads(), 0);
  assertNoSecrets(result);
});

for (const status of STATUSES) {
  test(`setMyStatus: подтверждённый ${status} подписывается в Main и отправляется`, async () => {
    const f = fixture();
    const before = Date.now();
    const result = await f.invoke({ status });
    const after = Date.now();
    assert.equal(f.dialogs.length, 1);
    assert.equal(f.calls.length, 1);
    const request = f.calls[0];
    assert.equal(request.method, 'PUT');
    assert.equal(request.path, '/api/presence/me');
    const body = request.body;
    assert.equal(body.status, status);
    assert.ok(Number.isInteger(body.ts));
    assert.ok(body.ts >= before && body.ts <= after);
    assert.equal(typeof body.nonce, 'string');
    assert.ok(body.nonce.length > 0);
    assert.equal(body.confirm_token, signature(body));
    assert.ok(f.secretReads() > 0);
    assert.equal(result.ok, true);
    assertNoSecrets(result, body.confirm_token);
  });
}

test('security: подпись связывает status, ts и nonce с MM_SEND_IPC_SECRET', () => {
  assert.equal(typeof security.signStatusConsent, 'function');
  const fields = { status: 'dnd', ts: NOW, nonce: 'nonce-original' };
  assert.equal(security.signStatusConsent(SECRET, fields), signature(fields));
  assert.notEqual(security.signStatusConsent('other-test-key', fields), signature(fields));
});

test('security: свежий токен принимается; просроченный и подменённый отклоняются', () => {
  assert.equal(typeof security.verifyStatusConsent, 'function');
  const fields = { status: 'online', ts: NOW, nonce: 'nonce-original' };
  const signed = { ...fields, confirm_token: signature(fields) };
  assert.equal(security.verifyStatusConsent(SECRET, signed, NOW), true);
  assert.equal(security.verifyStatusConsent(SECRET, signed, NOW + TTL - 1), true);
  assert.equal(security.verifyStatusConsent(SECRET, signed, NOW + TTL + 1), false);
  for (const changed of [
    { status: 'offline' }, { ts: NOW - 1 }, { nonce: 'nonce-tampered' },
    { confirm_token: `${signed.confirm_token[0] === '0' ? '1' : '0'}${signed.confirm_token.slice(1)}` },
    { confirm_token: '' }, { confirm_token: 'not-hex' },
  ]) {
    assert.equal(security.verifyStatusConsent(SECRET, { ...signed, ...changed }, NOW), false);
  }
  assert.equal(security.verifyStatusConsent('wrong-test-key', signed, NOW), false);
});
