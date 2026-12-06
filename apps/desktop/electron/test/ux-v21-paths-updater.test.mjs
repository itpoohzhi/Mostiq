import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolveAppPaths } from '../paths.mjs';
import { buildAppMenu } from '../menu.mjs';
import { compareVersions, verifySha256, safeUpdateUrl } from '../updater.mjs';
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
