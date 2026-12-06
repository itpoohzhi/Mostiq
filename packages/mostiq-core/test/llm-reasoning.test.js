import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GLOBAL_REASONING_EFFORT,
  REASONING_MODES,
  isEffortUnsupportedError,
  normalizeReasoningEffort,
  normalizeStoredSearchEffort,
  resolveEffectiveReasoningEffort,
  toWireReasoningEffort,
  isFastReasoningMode,
  isEffortHttp400Error,
  createEffortStripCache,
  redactSecrets,
  createDeadlineBudget,
} from '../src/llm-reasoning.js';

test('REASONING_MODES: Cloud.ru off|low|medium|high + auto, legacy minimal нормализуется в low', () => {
  assert.deepEqual([...REASONING_MODES], ['off', 'low', 'medium', 'high', 'auto']);
  assert.equal(DEFAULT_GLOBAL_REASONING_EFFORT, 'off');
});

test('normalizeReasoningEffort: none->off, minimal->low, invalid->off, strict fallback respected', () => {
  assert.equal(normalizeReasoningEffort('none'), 'off');
  assert.equal(normalizeReasoningEffort(' OFF '), 'off');
  assert.equal(normalizeReasoningEffort('minimal'), 'low');
  assert.equal(normalizeReasoningEffort('low'), 'low');
  assert.equal(normalizeReasoningEffort('medium'), 'medium');
  assert.equal(normalizeReasoningEffort('HIGH'), 'high');
  assert.equal(normalizeReasoningEffort('auto'), 'auto');
  assert.equal(normalizeReasoningEffort('garbage-value'), 'off');
  assert.equal(normalizeReasoningEffort(undefined, { fallback: 'medium' }), 'medium');
  assert.equal(normalizeStoredSearchEffort(null), null);
  assert.equal(normalizeStoredSearchEffort(''), null);
  assert.equal(normalizeStoredSearchEffort('none'), 'off');
  assert.equal(normalizeStoredSearchEffort('unknown'), 'off');
});

test('resolveEffectiveReasoningEffort: search=null inherits global; explicit overrides; wire mapping', () => {
  assert.equal(resolveEffectiveReasoningEffort('low', null), 'low');
  assert.equal(resolveEffectiveReasoningEffort('auto', null), 'auto');
  assert.equal(resolveEffectiveReasoningEffort('auto', 'off'), 'off');
  assert.equal(toWireReasoningEffort('auto'), undefined);
  // Cloud.ru: 'off' уходит как 'off' (не 'none'), legacy 'minimal' -> 'low' (иначе HTTP 422).
  assert.equal(toWireReasoningEffort('off'), 'off');
  assert.equal(toWireReasoningEffort('none'), 'off');
  assert.equal(toWireReasoningEffort('minimal'), 'low');
  assert.equal(toWireReasoningEffort('low', 'https://foundation-models.api.cloud.ru/v1'), 'low');
  assert.equal(toWireReasoningEffort('medium'), 'medium');
  assert.equal(toWireReasoningEffort('high'), 'high');
  assert.equal(isFastReasoningMode('off'), true);
  assert.equal(isFastReasoningMode('minimal'), true);
  assert.equal(isFastReasoningMode('medium'), false);
  assert.equal(isFastReasoningMode('auto'), false);
});

test('isEffortHttp400Error: 400 и 422 об reasoning/effort; прочие ошибки и статусы — нет', () => {
  assert.equal(isEffortHttp400Error(400, 'Unsupported parameter: reasoning_effort="none"'), true);
  assert.equal(isEffortHttp400Error(400, 'Invalid reasoning effort level'), true);
  assert.equal(isEffortHttp400Error(422, '{"detail":[{"msg":"Input should be off, low, medium or high","loc":["body","reasoning_effort"],"type":"invalid"}]}'), true);
  assert.equal(isEffortHttp400Error('422', 'unknown reasoning_effort value minimal'), true);
  assert.equal(isEffortUnsupportedError, isEffortHttp400Error);
  assert.equal(isEffortHttp400Error(422, 'Unprocessable: messages must not be empty'), false);
  assert.equal(isEffortHttp400Error(400, 'Unsupported parameter: response_format'), false);
  assert.equal(isEffortHttp400Error(400, 'Context length exceeded'), false);
  assert.equal(isEffortHttp400Error(401, 'Unsupported reasoning_effort'), false);
  assert.equal(isEffortHttp400Error(429, 'Unsupported reasoning_effort'), false);
  assert.equal(isEffortHttp400Error(500, 'Unsupported reasoning_effort'), false);
});

test('createEffortStripCache caches by baseUrl+model+wireEffort with TTL', () => {
  let fakeNow = 1000;
  const cache = createEffortStripCache({ ttlMs: 600_000, now: () => fakeNow });
  assert.equal(cache.shouldStrip('https://giga/v1', 'm1', 'none'), false);
  cache.markStripped('https://giga/v1/', 'm1', 'none');
  assert.equal(cache.shouldStrip('https://giga/v1', 'm1', 'none'), true);
  assert.equal(cache.shouldStrip('https://giga/v1', 'm1', 'minimal'), false);
  fakeNow += 600_000;
  assert.equal(cache.shouldStrip('https://giga/v1', 'm1', 'none'), false);
});

test('redactSecrets strips tokens, keys, MMAUTHTOKEN and URL credentials', () => {
  const dirty = 'ERR Authorization: Bearer tok.123 key=sk-abcdef12345 MMAUTHTOKEN=mmsec9 session-token: sss1 api_key=kk2 https://alice:secret@mm.sberdevices.ru/x';
  const clean = redactSecrets(dirty);
  for (const leak of ['tok.123', 'abcdef12345', 'mmsec9', 'sss1', 'kk2', 'alice:secret']) {
    assert.equal(clean.includes(leak), false, `Secret leaked: ${leak}`);
  }
});

test('createDeadlineBudget aborts on parent abort or timeout cleanly', async () => {
  const parent = new AbortController();
  const b1 = createDeadlineBudget(5000, parent.signal);
  assert.ok(b1.remainingMs() > 0 && b1.remainingMs() <= 5000);
  parent.abort();
  assert.equal(b1.signal.aborted, true);
  b1.cleanup();

  const b2 = createDeadlineBudget(100);
  await new Promise((r) => setTimeout(r, 130));
  assert.equal(b2.signal.aborted, true);
  assert.equal(b2.isTimedOut(), true);
  b2.cleanup();
});
