import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createUpdater, loadCorporateCaPool } from '../updater.mjs';
import { registerUpdaterIpc } from '../updater-ipc.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

function mockGet(t, handler) {
  t.mock.method(https, 'get', (url, options, callback) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = (err) => { if (err) queueMicrotask(() => req.emit('error', err)); };
    queueMicrotask(() => handler(String(url), options, callback, req));
    return req;
  });
}

test('R-UPDATER-01: использует прямой https.Agent и загружает корпоративный CA-пул', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-ca-'));
  const caFile = path.join(dir, 'corp-ca.pem');
  fs.writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nTESTCA\n-----END CERTIFICATE-----\n');
  const prevCa = process.env.MM_LLM_CA_FILE;
  const prevProxy = process.env.HTTPS_PROXY;
  process.env.MM_LLM_CA_FILE = caFile;
  process.env.HTTPS_PROXY = 'http://127.0.0.1:9999';
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (prevCa === undefined) delete process.env.MM_LLM_CA_FILE; else process.env.MM_LLM_CA_FILE = prevCa;
    if (prevProxy === undefined) delete process.env.HTTPS_PROXY; else process.env.HTTPS_PROXY = prevProxy;
  });

  const pool = loadCorporateCaPool();
  assert.ok(Array.isArray(pool) && pool.some((c) => c.includes('TESTCA')));

  let seenAgent = null;
  mockGet(t, (_url, options, callback) => {
    seenAgent = options.agent;
    const res = new PassThrough();
    res.statusCode = 200;
    res.headers = {};
    callback(res);
    res.end('[]');
  });
  const updater = createUpdater({
    app: { getVersion: () => '0.2.2', getPath: () => dir },
    coreDir: path.join(repoRoot, 'packages/mostiq-core'),
    dataDir: dir,
  });
  const result = await updater.check(false);
  assert.deepEqual(result, { status: 'up_to_date', manual: false });
  assert.ok(seenAgent instanceof https.Agent);
  assert.equal(seenAgent.keepAlive, false);
});

test('R-UPDATER-01: 404 без токена -> needs_token, 404 с токеном -> release_not_found', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-404-'));
  const prevMostiq = process.env.MOSTIQ_GITLAB_TOKEN;
  const prevGitlab = process.env.GITLAB_TOKEN;
  delete process.env.MOSTIQ_GITLAB_TOKEN;
  delete process.env.GITLAB_TOKEN;
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (prevMostiq === undefined) delete process.env.MOSTIQ_GITLAB_TOKEN; else process.env.MOSTIQ_GITLAB_TOKEN = prevMostiq;
    if (prevGitlab === undefined) delete process.env.GITLAB_TOKEN; else process.env.GITLAB_TOKEN = prevGitlab;
  });

  mockGet(t, (_url, _options, callback) => {
    const res = new PassThrough();
    res.statusCode = 404;
    res.headers = {};
    callback(res);
    res.end();
  });
  const updater = createUpdater({
    app: { getVersion: () => '0.2.2', getPath: () => dir },
    coreDir: path.join(repoRoot, 'packages/mostiq-core'),
    dataDir: dir,
  });
  const noTok = await updater.check(false);
  assert.equal(noTok.status, 'needs_token');
  assert.equal(noTok.errorCode, 'needs_token');
  assert.match(noTok.errorMessage, /токен/i);

  process.env.MOSTIQ_GITLAB_TOKEN = 'fixture-token-value';
  const withTok = await updater.check(true);
  assert.equal(withTok.status, 'error');
  assert.equal(withTok.errorCode, 'release_not_found');
  assert.match(withTok.errorMessage, /Релиз не найден/);
});

test('R-UPDATER-01: безопасные редиректы в пределах origin/path и блокировка чужого origin без утечки токена', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-redir-'));
  const prev = process.env.MOSTIQ_GITLAB_TOKEN;
  process.env.MOSTIQ_GITLAB_TOKEN = 'secret-redirect-token';
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (prev === undefined) delete process.env.MOSTIQ_GITLAB_TOKEN; else process.env.MOSTIQ_GITLAB_TOKEN = prev;
  });

  const requestedUrls = [];
  let mode = 'same-origin';
  mockGet(t, (url, options, callback) => {
    requestedUrls.push({ url, token: options.headers['PRIVATE-TOKEN'] });
    const res = new PassThrough();
    if (mode === 'same-origin' && requestedUrls.length === 1) {
      res.statusCode = 302;
      res.headers = { location: '/api/v4/projects/689/releases' };
      callback(res);
      res.end();
      return;
    }
    if (mode === 'foreign') {
      res.statusCode = 302;
      res.headers = { location: 'https://evil.example.com/steal' };
      callback(res);
      res.end();
      return;
    }
    res.statusCode = 200;
    res.headers = {};
    callback(res);
    res.end('[]');
  });

  const updater = createUpdater({
    app: { getVersion: () => '0.2.2', getPath: () => dir },
    coreDir: path.join(repoRoot, 'packages/mostiq-core'),
    dataDir: dir,
  });
  const ok = await updater.check(true);
  assert.equal(ok.status, 'up_to_date');
  assert.equal(requestedUrls.length, 2);

  requestedUrls.length = 0;
  mode = 'foreign';
  const blocked = await updater.check(true);
  assert.equal(blocked.status, 'error');
  assert.equal(blocked.errorCode, 'redirect_blocked');
  assert.equal(requestedUrls.some((r) => r.url.includes('evil.example.com')), false);
});

test('R-UPDATER-01: диагностика network_offline/tls_error, ошибка glab -> needs_token, IPC manual', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-diag-'));
  const prev = process.env.MOSTIQ_GITLAB_TOKEN;
  process.env.MOSTIQ_GITLAB_TOKEN = 'fixture';
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (prev === undefined) delete process.env.MOSTIQ_GITLAB_TOKEN; else process.env.MOSTIQ_GITLAB_TOKEN = prev;
  });

  let nextErr = Object.assign(new Error('reset'), { code: 'ECONNRESET' });
  t.mock.method(https, 'get', () => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = () => {};
    queueMicrotask(() => req.emit('error', nextErr));
    return req;
  });

  const updater = createUpdater({
    app: { getVersion: () => '0.2.2', getPath: () => dir },
    coreDir: path.join(repoRoot, 'packages/mostiq-core'),
    dataDir: dir,
    execImpl: async () => {
      throw Object.assign(new Error('glab exited 1'), { stderr: 'secret stderr leak' });
    },
  });

  const net = await updater.check(false);
  assert.deepEqual(net, {
    status: 'error',
    manual: false,
    errorCode: 'network_offline',
    errorMessage: 'Нет связи с GitLab (проверьте корпоративный VPN)',
  });

  nextErr = Object.assign(new Error('unable to verify leaf signature'), { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' });
  const tlsErr = await updater.check(true);
  assert.equal(tlsErr.errorCode, 'tls_error');
  assert.match(tlsErr.errorMessage, /TLS/);

  const glabFail = await updater.setToken({ fromGlab: true });
  assert.equal(glabFail.status, 'needs_token');
  assert.equal(glabFail.errorCode, 'glab_import_failed');
  assert.equal(glabFail.errorMessage.includes('secret stderr leak'), false);

  const handlers = new Map();
  const calls = [];
  registerUpdaterIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    updater: { check: (m) => { calls.push(m); return { status: 'up_to_date', manual: m }; } },
    isTrustedSender: () => true,
  });
  const frame = {};
  const ev = { senderFrame: frame, sender: { mainFrame: frame } };
  const check = handlers.get('update:check');
  await check(ev, undefined);
  await check(ev, { manual: false });
  await check(ev, { manual: true });
  assert.deepEqual(calls, [true, false, true]);
  assert.equal((await check(ev, { manual: 'nope' })).status, 'error');
});

test('R-UPDATER-01: абсолютные пути /usr/bin/{ditto,codesign,xattr} в updater.mjs и updater-install.mjs', () => {
  const upd = fs.readFileSync(path.join(repoRoot, 'apps/desktop/electron/updater.mjs'), 'utf8');
  const inst = fs.readFileSync(path.join(repoRoot, 'apps/desktop/electron/updater-install.mjs'), 'utf8');
  assert.ok(upd.includes('/usr/bin/ditto'));
  assert.ok(inst.includes('/usr/bin/ditto'));
  assert.ok(inst.includes('/usr/bin/codesign'));
  assert.ok(inst.includes('/usr/bin/xattr'));
});
