import test from 'node:test';
import assert from 'node:assert/strict';
import { LlmHealthMonitor } from '../src/llm-status.js';

const response = () => ({ ok: true, json: async () => ({ data: [{ id: 'test-model' }] }) });

test('глобальный fetch направляется через safeLlmFetch', async () => {
  const originalFetch = globalThis.fetch;
  let rawCalls = 0;
  let safeCalls = 0;
  globalThis.fetch = async () => { rawCalls += 1; throw new Error('Сырой fetch запрещён'); };
  try {
    const monitor = new LlmHealthMonitor({
      baseUrl: 'https://llm.test/v1', fetchImpl: globalThis.fetch,
      safeLlmFetchImpl: async (url, init, options) => {
        safeCalls += 1;
        assert.equal(url, 'https://llm.test/v1/models');
        assert.equal(init.method, 'GET');
        assert.equal(init.headers.authorization, 'Bearer test-token');
        assert.ok(init.signal instanceof AbortSignal);
        assert.ok(options.timeoutMs > 0);
        return response();
      },
    });
    const snapshot = await monitor.probe({ token: 'test-token' });
    assert.equal(snapshot.llm_available, true);
    assert.deepEqual(snapshot.models, ['test-model']);
    assert.equal(safeCalls, 1);
    assert.equal(rawCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

for (const source of ['fetchImpl', 'llmModelsFetch', 'probe']) {
  test(`пользовательский ${source} работает без DNS и safeLlmFetch`, async () => {
    let calls = 0;
    const customFetch = async (url, init) => {
      calls += 1;
      assert.equal(url, 'https://llm.test/v1/models');
      assert.equal(init.method, 'GET');
      return response();
    };
    const monitor = new LlmHealthMonitor({
      baseUrl: 'https://llm.test/v1',
      ...(source === 'probe' ? {} : { [source]: customFetch }),
      safeLlmFetchImpl: async () => { throw new Error('Не должен вызываться'); },
    });
    const snapshot = await monitor.probe({ token: 'test-token', ...(source === 'probe' ? { fetchImpl: customFetch } : {}) });
    assert.equal(snapshot.llm_available, true);
    assert.deepEqual(snapshot.models, ['test-model']);
    assert.equal(calls, 1);
  });
}
