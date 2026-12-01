import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GLOBAL_REASONING_EFFORT,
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

test('normalizeReasoningEffort: none->off, invalid->off, strict fallback respected', () => {
  assert.equal(DEFAULT_GLOBAL_REASONING_EFFORT, 'minimal');
  assert.equal(normalizeReasoningEffort('none'), 'off');
  assert.equal(normalizeReasoningEffort(' OFF '), 'off');
  assert.equal(normalizeReasoningEffort('minimal'), 'minimal');
  assert.equal(normalizeReasoningEffort('low'), 'low');
  assert.equal(normalizeReasoningEffort('auto'), 'auto');
  assert.equal(normalizeReasoningEffort('garbage-value'), 'off');
  assert.equal(normalizeReasoningEffort(undefined, { fallback: 'minimal' }), 'minimal');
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
  assert.equal(toWireReasoningEffort('off'), 'none');
  assert.equal(toWireReasoningEffort('minimal'), 'minimal');
  assert.equal(toWireReasoningEffort('low'), 'low');
  assert.equal(isFastReasoningMode('off'), true);
  assert.equal(isFastReasoningMode('minimal'), true);
  assert.equal(isFastReasoningMode('low'), false);
  assert.equal(isFastReasoningMode('auto'), false);
});

test('isEffortHttp400Error rejects non-effort 400 and non-400 statuses', () => {
  assert.equal(isEffortHttp400Error(400, 'Unsupported parameter: reasoning_effort="none"'), true);
  assert.equal(isEffortHttp400Error(400, 'Invalid reasoning effort level'), true);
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
