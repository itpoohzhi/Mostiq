// Единый SSOT режимов размышлений LLM, retry-кэша 400 и санитизации секретов.

// Cloud.ru принимает off|low|medium|high; legacy 'minimal' даёт HTTP 422 и нормализуется в 'low'.
export const REASONING_MODES = Object.freeze(['off', 'low', 'medium', 'high', 'auto']);
export const DEFAULT_GLOBAL_REASONING_EFFORT = 'off';
export const DEFAULT_SEARCH_ASSIST_TIMEOUT_MS = 8000;
export const DEFAULT_ENRICH_TIMEOUT_MS = 60000;
export const EFFORT_STRIP_TTL_MS = 10 * 60 * 1000;

export function normalizeReasoningEffort(raw, { fallback = 'off' } = {}) {
  if (raw === null || raw === undefined) return fallback;
  const val = String(raw).trim().toLowerCase();
  if (!val) return fallback;
  if (val === 'none' || val === 'off') return 'off';
  if (val === 'minimal') return 'low';
  if (val === 'low' || val === 'medium' || val === 'high' || val === 'auto') return val;
  return 'off';
}

export function normalizeStoredSearchEffort(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  return normalizeReasoningEffort(raw, { fallback: 'off' });
}

export function resolveEffectiveReasoningEffort(globalEffort, searchEffort = null) {
  const normSearch = normalizeStoredSearchEffort(searchEffort);
  if (normSearch !== null) return normSearch;
  return normalizeReasoningEffort(globalEffort, { fallback: DEFAULT_GLOBAL_REASONING_EFFORT });
}

// Cloud.ru получает 'off', LiteLLM/GigaGateway — 'none'; 'auto' не отправляется.
export function toWireReasoningEffort(mode, baseUrl = '') {
  const norm = normalizeReasoningEffort(mode, { fallback: 'off' });
  if (norm === 'off' && /gigagateway|\/litellm(\/|$)/i.test(String(baseUrl || ''))) return 'none';
  return norm === 'auto' ? undefined : norm;
}

export function isFastReasoningMode(mode) {
  const norm = normalizeReasoningEffort(mode, { fallback: 'off' });
  return norm === 'off' || norm === 'low';
}

// Ретрай со снятием reasoning_effort допустим только при HTTP 400/422 об ошибке именно reasoning/effort.
export function isEffortHttp400Error(status, bodyText = '') {
  const code = Number(status);
  if (code !== 400 && code !== 422) return false;
  const text = String(bodyText || '');
  const mentionsEffort = /reasoning[_ ]?effort|\beffort\b|reasoning/i.test(text);
  const mentionsUnsupported = /unsupported|unknown|unrecognized|invalid|not\s+supported|literal_error|input\s+should\s+be|not\s+allowed/i.test(text);
  return mentionsEffort && mentionsUnsupported;
}
export const isEffortUnsupportedError = isEffortHttp400Error;

export function createEffortStripCache({ ttlMs = EFFORT_STRIP_TTL_MS, now = Date.now } = {}) {
  const store = new Map();
  const makeKey = (baseUrl, model, wireEffort) => `${String(baseUrl || '').replace(/\/+$/, '')}\0${String(model || '')}\0${String(wireEffort || '')}`;
  return {
    shouldStrip(baseUrl, model, wireEffort) {
      if (!wireEffort) return false;
      const k = makeKey(baseUrl, model, wireEffort);
      const exp = store.get(k);
      if (exp === undefined) return false;
      if (now() >= exp) { store.delete(k); return false; }
      return true;
    },
    markStripped(baseUrl, model, wireEffort) {
      if (!wireEffort) return;
      store.set(makeKey(baseUrl, model, wireEffort), now() + ttlMs);
    },
    clear() { store.clear(); },
    size() { return store.size; },
  };
}

export function redactSecrets(raw) {
  return String(raw || '')
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1***:***@')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(/\b(sk-[A-Za-z0-9._-]{6,})/g, 'sk-***')
    .replace(/\b(MMAUTHTOKEN|session-token|api_key|token)\s*[:=]\s*[^\s,;]+/gi, '$1=***');
}

export function createDeadlineBudget(totalMs, parentSignal = null) {
  const ms = Math.max(100, Number(totalMs) || DEFAULT_SEARCH_ASSIST_TIMEOUT_MS);
  const ctrl = new AbortController();
  const startedAt = Date.now();
  const deadlineAt = startedAt + ms;
  let timedOut = false;

  const onParentAbort = () => ctrl.abort(parentSignal?.reason || new Error('ABORTED'));
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort();
    else parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort(new Error('LLM_DEADLINE_EXCEEDED'));
  }, ms);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    signal: ctrl.signal,
    isTimedOut: () => timedOut,
    elapsedMs: () => Math.max(0, Date.now() - startedAt),
    remainingMs: () => Math.max(0, deadlineAt - Date.now()),
    cleanup() {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
    },
  };
}
