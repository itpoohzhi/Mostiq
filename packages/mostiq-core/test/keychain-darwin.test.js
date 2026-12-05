import test from 'node:test';
import assert from 'node:assert/strict';
import { readGenericPassword, writeGenericPassword } from '../src/keychain-darwin.js';

test('writeGenericPassword: ошибка execFile не утекает секрет через message/cmd/JSON', async () => {
  const leaky = Object.assign(
    new Error('Command failed: security add-generic-password -U -s https://gw -a mostiq -w SENTINEL_TOKEN\nerr'),
    { code: 1, cmd: 'security add-generic-password -U -s https://gw -a mostiq -w SENTINEL_TOKEN' },
  );
  await assert.rejects(
    () => writeGenericPassword(
      { service: 'https://gw', account: 'mostiq', secret: 'SENTINEL_TOKEN' },
      { platform: 'darwin', execFile: (_b, _a, _o, cb) => cb(leaky) },
    ),
    (err) => {
      assert.equal(err.message, 'Failed to write generic password to macOS Keychain');
      assert.equal(err.cmd, undefined);
      assert.ok(!JSON.stringify(err).includes('SENTINEL_TOKEN'));
      assert.ok(!String(err.message).includes('SENTINEL_TOKEN'));
      return true;
    },
  );
});

test('на не-darwin платформе сразу возвращает null без вызова execFile', async () => {
  let called = false;
  const res = await readGenericPassword(
    { service: 'mostiq.llm', account: 'api-key' },
    { platform: 'linux', execFile: () => { called = true; } },
  );
  assert.equal(res, null);
  assert.equal(called, false);
});

test('валидирует service и account по строгому regex', async () => {
  await assert.rejects(
    () => readGenericPassword({ service: 'bad;rm -rf', account: 'acc' }, { platform: 'darwin', execFile: () => {} }),
    TypeError,
  );
  await assert.rejects(
    () => readGenericPassword({ service: 'mostiq.llm', account: '' }, { platform: 'darwin', execFile: () => {} }),
    TypeError,
  );
});

test('вызывает security с shell:false, timeout:5000 и возвращает секрет без хвостового \\n', async () => {
  let captured = null;
  const res = await readGenericPassword(
    { service: 'mostiq.llm', account: 'token-1' },
    {
      platform: 'darwin',
      execFile: (bin, args, opts, cb) => {
        captured = { bin, args, opts };
        cb(null, 'sk-test-123\n');
      },
    },
  );
  assert.equal(res, 'sk-test-123');
  assert.equal(captured.bin, 'security');
  assert.deepEqual(captured.args, ['find-generic-password', '-s', 'mostiq.llm', '-a', 'token-1', '-w']);
  assert.equal(captured.opts.shell, false);
  assert.equal(captured.opts.timeout, 5000);
});

test('exit 44 возвращает null, прочие ошибки не содержат секретов', async () => {
  const missing = await readGenericPassword(
    { service: 'mostiq.llm', account: 'none' },
    {
      platform: 'darwin',
      execFile: (_b, _a, _o, cb) => cb(Object.assign(new Error('not found'), { code: 44 })),
    },
  );
  assert.equal(missing, null);

  await assert.rejects(
    () => readGenericPassword(
      { service: 'mostiq.llm', account: 'err' },
      {
        platform: 'darwin',
        execFile: (_b, _a, _o, cb) => cb(Object.assign(new Error('secret-leak-in-stderr'), { code: 1 })),
      },
    ),
    (err) => !String(err.message).includes('secret-leak-in-stderr'),
  );
});
