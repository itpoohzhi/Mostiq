import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createCoreSupervisor, stripProxyEnv } from '../core-process.mjs';

const proxyKeys = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY'];
const proxyEnv = Object.fromEntries(proxyKeys.map((key) => [key, key === 'NODE_USE_ENV_PROXY' ? '1' : 'http://127.0.0.1:10820']));

test('stripProxyEnv возвращает копию, сохраняя исходное окружение', () => {
  const rawEnv = { ...proxyEnv, PATH: '/usr/bin', NO_PROXY: 'localhost' };
  const clean = stripProxyEnv(rawEnv);
  assert.notEqual(clean, rawEnv);
  assert.deepEqual(clean, { PATH: '/usr/bin', NO_PROXY: 'localhost' });
  assert.deepEqual(rawEnv, { ...proxyEnv, PATH: '/usr/bin', NO_PROXY: 'localhost' });
});

for (const keepProxy of [undefined, '0', '1']) {
  test(`Core получает очищенный env; MOSTIQ_KEEP_PROXY=${keepProxy}`, () => {
    const env = { ...proxyEnv, PATH: '/usr/bin', MM_CLIENT_DATA_DIR: '/tmp/mostiq-test', ELECTRON_RUN_AS_NODE: '0' };
    if (keepProxy !== undefined) env.MOSTIQ_KEEP_PROXY = keepProxy;
    let childEnv;
    const child = new EventEmitter();
    child.kill = () => { child.emit('exit', 0, 'SIGTERM'); };
    const supervisor = createCoreSupervisor({
      entry: '/tmp/mostiq-test/server.js', env,
      spawnImpl: (_exec, _args, options) => { childEnv = options.env; return child; },
    });
    try {
      supervisor.start();
      assert.equal(childEnv.ELECTRON_RUN_AS_NODE, '1');
      assert.equal(childEnv.PATH, env.PATH);
      assert.equal(childEnv.MM_CLIENT_DATA_DIR, env.MM_CLIENT_DATA_DIR);
      assert.equal(childEnv.MOSTIQ_KEEP_PROXY, keepProxy);
      for (const key of proxyKeys) {
        assert.equal(Object.hasOwn(childEnv, key), keepProxy === '1');
        assert.equal(childEnv[key], keepProxy === '1' ? proxyEnv[key] : undefined);
        assert.equal(env[key], proxyEnv[key]);
      }
    } finally {
      supervisor.stop();
    }
  });
}
