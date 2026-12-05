// Тесты C-14: приоритет источника LLM-ключа (saved -> env -> keychain DI) и метаданные таймаута пробы.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readLlmTokenWithSource } from '../src/llm-settings.js';
import { LlmHealthMonitor } from '../src/llm-status.js';

test('C-14: приоритет ключа saved -> env -> keychain (darwin DI)', async () => {
  const fromSaved = await readLlmTokenWithSource({
    env: { MM_LLM_API_KEY: 'env-key-1' },
    platform: 'darwin',
    readGenericPassword: async () => 'kc-key-2',
    secretStore: { getSecret: async () => 'saved-key-3' },
  });
  assert.deepEqual(fromSaved, { token: 'saved-key-3', source: 'saved' });

  const fromEnv = await readLlmTokenWithSource({
    env: { MM_LLM_API_KEY: 'env-key-1' },
    platform: 'darwin',
    readGenericPassword: async () => 'kc-key-2',
  });
  assert.deepEqual(fromEnv, { token: 'env-key-1', source: 'env' });

  const fromKeychain = await readLlmTokenWithSource({
    env: {},
    platform: 'darwin',
    readGenericPassword: async () => 'kc-key-2',
  });
  assert.deepEqual(fromKeychain, { token: 'kc-key-2', source: 'keychain' });

  const nonDarwin = await readLlmTokenWithSource({
    env: {},
    platform: 'linux',
    readGenericPassword: async () => 'kc-key-2',
  });
  assert.deepEqual(nonDarwin, { token: '', source: 'none' });
});

test('C-14: при AbortError/таймауте пробы /models возвращает LLM_PROBE_TIMEOUT без утечки ключа', async () => {
  const monitor = new LlmHealthMonitor({
    baseUrl: 'https://llm.example.com/v1',
    platform: 'linux', // герметично: без обращения к macOS Keychain
    env: { MM_LLM_API_KEY: 'super-secret-llm-key' },
  });
  const snap = await monitor.probe({
    fetchImpl: async () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    },
  });
  assert.equal(snap.llm_available, false);
  assert.equal(snap.code, 'LLM_PROBE_TIMEOUT');
  assert.equal(snap.endpointHost, 'llm.example.com');
  assert.ok(Number.isFinite(snap.timeoutMs) && snap.timeoutMs > 0);
  assert.ok(Number.isFinite(snap.elapsedMs) && snap.elapsedMs >= 0);
  assert.ok(!JSON.stringify(snap).includes('super-secret-llm-key'));
});
