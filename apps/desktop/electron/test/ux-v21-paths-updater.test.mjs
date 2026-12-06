import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolveAppPaths } from '../paths.mjs';
import { buildAppMenu } from '../menu.mjs';
import { compareVersions, verifySha256, safeUpdateUrl, GLAB_TOKEN_ARGS, resolveGlabBinary, createUpdater } from '../updater.mjs';
import { buildInstallCommand } from '../updater-install.mjs';
import { createCoreClient } from '../ipc.mjs';
import { createBeforeRequestHandler } from '../security.mjs';
import { assertSafeLlmUrl, GITLAB_HOST } from '../../../../packages/mostiq-core/src/egress-policy.js';
import { registerUpdaterIpc } from '../updater-ipc.mjs';

test('dev and packaged paths preserve unpacked Core and app assets', () => {
  const dev = resolveAppPaths({ isPackaged: false, electronDir: '/repo/apps/desktop/electron' });
  assert.equal(dev.rootBase, '/repo'); assert.equal(dev.coreEntry, '/repo/packages/mostiq-core/src/index.js');
  assert.equal(dev.distIndexHtml, '/repo/apps/desktop/dist/index.html');
  const packed = resolveAppPaths({ isPackaged: true, resourcesPath: '/Applications/Giga MostIQ.app/Contents/Resources' });
  assert.equal(packed.coreDir, packed.rootBase + '/packages/mostiq-core');
  assert.equal(packed.distIndexHtml, packed.rootBase + '/app/dist/index.html');
  assert.equal(packed.iconPath, packed.rootBase + '/app/electron/assets/app-icon.png');
});
test('application menu checks updates explicitly', () => {
  let calls = 0;
  const menu = buildAppMenu(() => calls++);
  assert.equal(menu[0].label, 'Giga MostIQ');
  menu[0].submenu.find((item) => item.label === 'Проверить обновления…').click();
  assert.equal(calls, 1);
});
test('semver comparison, digest verification and URL restrictions', () => {
  assert.equal(compareVersions('v0.10.0', '0.2.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.2.0', '1.0.0'), -1);
  assert.throws(() => compareVersions('garbage', '1.0.0'));
  const bytes = Buffer.from('archive');
  assert.equal(verifySha256(bytes, createHash('sha256').update(bytes).digest('hex')), true);
  assert.throws(() => verifySha256(bytes, '0'.repeat(64)));
  assert.throws(() => safeUpdateUrl('https://example.com/archive.zip'));
  assert.throws(() => safeUpdateUrl('https://user:pass@gl.eye.sbdv.ru/api/v4/projects/689/packages/generic/mostiq-macos/x'));
});
test('AbortError is returned as cancellation without rejection', async () => {
  for (const error of [Object.assign(new Error(), { name: 'AbortError' }), Object.assign(new Error(), { code: 'ABORT_ERR' })]) {
    const client = createCoreClient({ port: 8787, dataDir: '/tmp/absent', fetchImpl: async () => { throw error; } });
    assert.deepEqual(await client.request('/search'), { ok: false, aborted: true });
  }
});
test('GitLab and LLM embedding/models URLs pass egress validation', () => {
  assert.equal(assertSafeLlmUrl(`https://${GITLAB_HOST}/api/v4/projects/689/releases`).hostname, 'gl.eye.sbdv.ru');
  for (const suffix of ['embeddings', 'models', 'chat/completions']) {
    assert.equal(assertSafeLlmUrl(`https://gigagateway.eye.salute.ru/v1/${suffix}`).pathname, `/v1/${suffix}`);
  }
});
test('request filter rejects spoofed hosts and files outside dist', () => {
  const handler = createBeforeRequestHandler({ distDir: '/app/dist' });
  for (const [url, allowed] of [['http://127.0.0.1:8787/api', true], ['http://127.0.0.1.evil:8787/', false],
    ['file:///app/dist/index.html', true], ['file:///app/dist/../secret', false], ['https://gl.eye.sbdv.ru/', false]]) {
    handler({ url }, (result) => assert.equal(result.cancel, !allowed, url));
  }
});
test('updater IPC rejects subframes and invalid schemas', async () => {
  const handlers = new Map(); let calls = 0;
  registerUpdaterIpc({ ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    updater: { setToken: () => { calls++; return { status: 'available' }; } }, isTrustedSender: () => true });
  const frame = {}; const event = { senderFrame: frame, sender: { mainFrame: frame } };
  const set = handlers.get('update:set-token');
  assert.equal((await set(event, { token: 'x', extra: true })).status, 'error');
  assert.equal((await set({ ...event, senderFrame: {} }, { token: 'x' })).status, 'error');
  assert.equal((await set(event, { fromGlab: true })).status, 'available'); assert.equal(calls, 1);
});

test('updater check selects newest compatible release and handles authentication errors', async (t) => {
  const { createUpdater } = await import('../updater.mjs');
  const https = (await import('node:https')).default;
  const { PassThrough } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const old = process.env.MOSTIQ_GITLAB_TOKEN;
  process.env.MOSTIQ_GITLAB_TOKEN = 'fixture';
  t.after(() => { if (old === undefined) delete process.env.MOSTIQ_GITLAB_TOKEN; else process.env.MOSTIQ_GITLAB_TOKEN = old; });
  const base = 'https://gl.eye.sbdv.ru/api/v4/projects/689/packages/generic/mostiq-macos/0.3.0/';
  let denied = false;
  t.mock.method(https, 'get', (url, options, callback) => {
    assert.equal(options.headers['PRIVATE-TOKEN'], 'fixture');
    const req = new EventEmitter(); req.setTimeout = () => req; req.destroy = () => {};
    queueMicrotask(() => {
      const res = new PassThrough(); res.statusCode = denied ? 401 : 200; res.headers = {};
      callback(res);
      res.end(JSON.stringify(String(url).endsWith('/releases')
        ? [{ tag_name: 'v0.3.0', assets: { links: [{ name: 'latest.json', url: base + 'latest.json' }] } },
          { tag_name: 'v0.2.0', assets: { links: [] } }]
        : { version: '0.3.0', file: 'app.zip', sha256: 'a'.repeat(64), url: base + 'app.zip',
          platform: process.platform, arch: process.arch }));
    });
    return req;
  });
  const states = [];
  const updater = createUpdater({ app: { getVersion: () => '0.2.0', getPath: () => '/tmp' },
    emit: (channel, state) => states.push({ channel, state }) });
  assert.deepEqual(await updater.check(true), { status: 'available', version: '0.3.0', manual: true });
  assert.equal(states[0].channel, 'update:status');
  denied = true;
  assert.equal((await updater.check(true)).status, 'needs_token');
});

test('updater removes temp dir on failed download and markHealthy prunes stale download-* dirs', async (t) => {
  const { createUpdater } = await import('../updater.mjs');
  const https = (await import('node:https')).default;
  const { PassThrough } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-upd-test-'));
  const old = process.env.MOSTIQ_GITLAB_TOKEN;
  process.env.MOSTIQ_GITLAB_TOKEN = 'fixture';
  t.after(() => {
    fs.rmSync(userData, { recursive: true, force: true });
    if (old === undefined) delete process.env.MOSTIQ_GITLAB_TOKEN; else process.env.MOSTIQ_GITLAB_TOKEN = old;
  });
  const base = 'https://gl.eye.sbdv.ru/api/v4/projects/689/packages/generic/mostiq-macos/0.3.0/';
  t.mock.method(https, 'get', (url, _options, callback) => {
    const req = new EventEmitter(); req.setTimeout = () => req; req.destroy = () => {};
    queueMicrotask(() => {
      const res = new PassThrough(); res.statusCode = 200; res.headers = {};
      callback(res);
      const s = String(url);
      if (s.endsWith('/releases')) res.end(JSON.stringify([{ tag_name: 'v0.3.0', assets: { links: [{ name: 'latest.json', url: base + 'latest.json' }] } }]));
      else if (s.endsWith('latest.json')) res.end(JSON.stringify({ version: '0.3.0', file: 'app.zip', sha256: 'a'.repeat(64), url: base + 'app.zip', platform: process.platform, arch: process.arch }));
      else res.end('b'.repeat(64) + '  app.zip\n');
    });
    return req;
  });
  const updater = createUpdater({ app: { getVersion: () => '0.2.0', getPath: () => userData, isPackaged: false } });
  assert.equal((await updater.check(true)).status, 'available');
  assert.equal((await updater.download()).status, 'error');
  const updatesDir = path.join(userData, 'updates');
  assert.deepEqual(fs.readdirSync(updatesDir).filter((n) => n.startsWith('download-')), []);

  fs.mkdirSync(path.join(updatesDir, 'download-stale-1'));
  fs.mkdirSync(path.join(updatesDir, 'download-stale-2'));
  fs.writeFileSync(path.join(updatesDir, 'keep.txt'), 'ok');
  updater.markHealthy();
  assert.equal(fs.existsSync(path.join(updatesDir, 'launch-health')), true);
  assert.equal(fs.existsSync(path.join(updatesDir, 'keep.txt')), true);
  assert.deepEqual(fs.readdirSync(updatesDir).filter((n) => n.startsWith('download-')), []);
});

test('updater rollback script matches exact target path with regex metacharacters without pkill -f', (t) => {
  const target = '/Applications/MostIQ (Test)+[1].app';
  const { command, args } = buildInstallCommand({ parentPid: 999, target, replacement: `${target}.update-999`, healthPath: '/tmp/health' });
  assert.equal(command, '/bin/sh');
  assert.equal(args[0], '-c');
  assert.equal(args[3], '999');
  assert.equal(args[4], target);
  const script = args[1];
  assert.equal(/pkill/.test(script), false);
  assert.match(script, /ps -ax -o pid=,command=/);
  assert.match(script, /awk/);
  assert.match(script, /while \[ "\$w" -lt 10 \]/);
  const pipeline = script.match(/^pids=\$\([\s\S]*?^'\)/m)?.[0];
  assert.ok(pipeline);
  const psOutput = [
    '  101 /Applications/MostIQ (Test)+[1].app/Contents/MacOS/Giga MostIQ',
    '  102 /Applications/MostIQ (Test)+[1].app/Contents/MacOS/Giga MostIQ --flag',
    '  103 /Applications/MostIQ XTestY+[1].app/Contents/MacOS/Giga MostIQ',
    '  104 /Applications/MostIQ (Test)+[1].app.prev/Contents/MacOS/Giga MostIQ',
    '  105 /usr/bin/vim /Applications/MostIQ (Test)+[1].app/Contents/MacOS/Giga MostIQ',
  ].join('\n') + '\n';
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-upd-ps-'));
  t.after(() => fs.rmSync(binDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(binDir, 'ps'), `#!/bin/sh\ncat <<'PS_OUTPUT'\n${psOutput}PS_OUTPUT\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${binDir}:${process.env.PATH}` };
  delete env.NEEDLE;
  const matched = execFileSync('/bin/sh', ['-c', `target="$1"\n${pipeline}\nprintf '%s\\n' "$pids"`, 'updater-test', target], {
    env,
    encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  assert.deepEqual(matched, ['101', '102']);
});

test('GLAB_TOKEN_ARGS and resolveGlabBinary prefer macOS Homebrew/usr-local paths', () => {
  assert.deepEqual(GLAB_TOKEN_ARGS, ['config', 'get', 'token', '--host', 'gl.eye.sbdv.ru']);
  assert.equal(resolveGlabBinary((p) => p === '/opt/homebrew/bin/glab' || p === '/usr/local/bin/glab'), '/opt/homebrew/bin/glab');
  assert.equal(resolveGlabBinary((p) => p === '/usr/local/bin/glab'), '/usr/local/bin/glab');
  assert.equal(resolveGlabBinary(() => false), 'glab');
});

test('setToken({ fromGlab: true }) stores token silently via GLAB_TOKEN_ARGS and rejects invalid outputs', async (t) => {
  const https = (await import('node:https')).default;
  const { PassThrough } = await import('node:stream');
  const { EventEmitter } = await import('node:events');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-glab-test-'));
  const oldMostiq = process.env.MOSTIQ_GITLAB_TOKEN;
  const oldGitlab = process.env.GITLAB_TOKEN;
  delete process.env.MOSTIQ_GITLAB_TOKEN;
  delete process.env.GITLAB_TOKEN;
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (oldMostiq === undefined) delete process.env.MOSTIQ_GITLAB_TOKEN; else process.env.MOSTIQ_GITLAB_TOKEN = oldMostiq;
    if (oldGitlab === undefined) delete process.env.GITLAB_TOKEN; else process.env.GITLAB_TOKEN = oldGitlab;
  });
  const printed = [];
  for (const method of ['log', 'info', 'warn', 'error']) {
    t.mock.method(console, method, (...args) => printed.push(args.join(' ')));
  }
  const secretValue = 'fixture-glab-secret-value';
  t.mock.method(https, 'get', (_url, options, callback) => {
    assert.equal(options.headers['PRIVATE-TOKEN'], secretValue);
    const req = new EventEmitter(); req.setTimeout = () => req; req.destroy = () => {};
    queueMicrotask(() => {
      const res = new PassThrough(); res.statusCode = 200; res.headers = {};
      callback(res); res.end('[]');
    });
    return req;
  });
  const calls = [];
  let stdout = `  ${secretValue}\n`;
  const updater = createUpdater({
    app: { getVersion: () => '0.2.1', getPath: () => tmpDir },
    coreDir: path.join(repoRoot, 'packages/mostiq-core'),
    dataDir: tmpDir,
    glabBinary: '/opt/homebrew/bin/glab',
    execImpl: async (bin, args, opts) => { calls.push({ bin, args, opts }); return { stdout }; },
  });
  const result = await updater.setToken({ fromGlab: true });
  assert.deepEqual(result, { status: 'up_to_date', manual: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bin, '/opt/homebrew/bin/glab');
  assert.deepEqual(calls[0].args, GLAB_TOKEN_ARGS);
  assert.equal(calls[0].opts.shell, false);
  assert.equal(fs.readFileSync(path.join(tmpDir, 'gitlab_token'), 'utf8').trim(), secretValue);
  assert.equal(printed.some((line) => line.includes(secretValue)), false);

  for (const bad of ['   \n', 'first-line\nsecond-line\n']) {
    stdout = bad;
    await assert.rejects(() => updater.setToken({ fromGlab: true }), /Некорректный токен/);
  }
});

test('updater and release script do not use glab auth token', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  for (const rel of ['apps/desktop/electron/updater.mjs', 'scripts/release-mac.mjs']) {
    const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
    assert.equal(/['"]auth['"]\s*,\s*['"]token['"]/.test(src), false, `${rel} must not use auth token`);
  }
});
