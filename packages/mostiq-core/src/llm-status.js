// LlmHealthMonitor: SSOT доступности LLM (AD-003), живой каталог /models и SSE-событие llm.status.
import { safeLlmFetch } from './egress-policy.js';
import { redactSecrets } from './llm-reasoning.js';
import { canonicalizeLlmUrl } from './keychain-darwin.js';
import { getAppSetting } from './notification-settings.js';
import {
  DEFAULT_LLM_BASE_URL,
  DEFAULT_LLM_MODEL,
  GIGAGATEWAY_DEFAULT_MODEL,
  isLoopbackLlmUrl,
} from './llm-defaults.js';
import { migrateLegacyLlmDefault, readLlmConfig, readLlmTokenWithSource } from './llm-settings.js';
import { str, clampInt } from './util.js';

export const LLM_PROBE_TIMEOUT_MS = 10000;
export const LLM_MODELS_LIMIT = 200;

const toModelId = (item) => str(typeof item === 'string' ? item : item?.id).trim();

const llmError = (code, message = code) => Object.assign(new Error(message), { code });

const UNREACHABLE_RE = /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|EHOSTUNREACH|ENETUNREACH|socket hang up|LLM_DNS_(FAILED|EMPTY)/i;

// Сетевые сбои (VPN/хост недоступны) → один машинный код LLM_UNREACHABLE; прочие причины — редактированный текст ошибки.
export function probeFailureReason(err) {
  const text = [err?.message, err?.code, err?.cause?.code, err?.cause?.message].map((v) => str(v)).join(' ');
  if (UNREACHABLE_RE.test(text)) return 'LLM_UNREACHABLE';
  return redactSecrets(str(err?.message) || String(err)).slice(0, 200) || 'LLM_UNAVAILABLE';
}

// Сохранённая модель имеет приоритет над рекомендуемыми моделями живого каталога.
export function pickDefaultModel(models, savedModel = '') {
  const list = Array.isArray(models) ? models.map(toModelId).filter(Boolean) : [];
  const saved = str(savedModel).trim();
  if (saved && list.includes(saved)) return saved;
  if (list.includes(GIGAGATEWAY_DEFAULT_MODEL)) return GIGAGATEWAY_DEFAULT_MODEL;
  const flash = list.find((id) => /deepseek/i.test(id) && /flash/i.test(id));
  if (flash) return flash;
  if (list.includes('web-access/moonshotai/Kimi-K2.6')) return 'web-access/moonshotai/Kimi-K2.6';
  return list[0] || '';
}

function initialSnapshot(cfg = null) {
  return {
    llm_available: false,
    reason: 'LLM_NOT_CHECKED',
    llm_status_reason: 'LLM_NOT_CHECKED',
    models: [],
    default_model: str(cfg?.model),
    base_url: str(cfg?.base_url),
    model: str(cfg?.model),
    checked_at: 0,
    llm_checked_at: null,
    latency_ms: 0,
  };
}

export class LlmHealthMonitor {
  #state;
  #deps;
  #inflight = null;
  #abortCtrl = null;
  #stopEpoch = 0;

  constructor(deps = {}) {
    this.#deps = deps;
    this.#state = initialSnapshot(this.#readConfig());
  }

  #readConfig(opts = {}) {
    const deps = this.#deps;
    const base = deps.db
      ? readLlmConfig(deps.db, deps.env)
      : {
        base_url: str(deps.baseUrl || deps.env?.MM_LLM_BASE_URL || DEFAULT_LLM_BASE_URL),
        model: str(deps.model || deps.env?.MM_LLM_MODEL || DEFAULT_LLM_MODEL),
        timeout_ms: LLM_PROBE_TIMEOUT_MS,
      };
    return {
      ...base,
      base_url: str(opts.baseUrl ?? opts.base_url ?? base.base_url).trim(),
      model: str(opts.model ?? base.model).trim(),
    };
  }

  getSnapshot() {
    const s = this.#state;
    return {
      llm_available: s.llm_available,
      reason: s.reason,
      llm_status_reason: s.llm_status_reason,
      models: [...s.models],
      available_models: [...s.models],
      default_model: s.default_model,
      recommended_model: s.default_model || null,
      base_url: s.base_url,
      model: s.model,
      checked_at: s.checked_at,
      llm_checked_at: s.llm_checked_at,
      latency_ms: s.latency_ms,
      ...(s.code ? { code: s.code, timeoutMs: s.timeoutMs, elapsedMs: s.elapsedMs, endpointHost: s.endpointHost } : {}),
    };
  }

  // Одиночная проба /models: параллельные вызовы без override разделяют один inflight-запрос.
  async probe(opts = {}) {
    const hasOverride = Boolean(opts && (opts.baseUrl || opts.base_url || opts.token !== undefined || opts.fetchImpl));
    if (hasOverride) return this.#runProbe(opts);
    if (!this.#inflight) {
      this.#inflight = this.#runProbe().finally(() => { this.#inflight = null; });
    }
    return this.#inflight;
  }

  check(opts = {}) {
    return this.probe(opts);
  }

  invalidate() {
    this.#state = initialSnapshot(this.#readConfig());
  }

  stop() {
    this.#stopEpoch += 1;
    if (this.#abortCtrl) {
      this.#abortCtrl.abort(new Error('LLM_MONITOR_STOPPED'));
      this.#abortCtrl = null;
    }
  }

  async listModels(opts = {}) {
    const cfg = this.#readConfig(opts);
    const savedRaw = this.#deps.db ? getAppSetting(this.#deps.db, 'llm_settings', null) : null;
    if (savedRaw && savedRaw.enabled === false) {
      // UX-v20 REQ-05: выключенный LLM — никаких исходящих вызовов (/models не запрашивается).
      return {
        ok: false, models: [], available_models: [], default_model: '', recommended_model: null,
        base_url: cfg.base_url, llm_available: false, llm_status_reason: 'LLM_DISABLED', reason: 'LLM_DISABLED',
        llm_checked_at: this.#state.llm_checked_at,
      };
    }
    const snap = await this.probe(opts);
    return {
      ok: snap.llm_available,
      models: [...snap.models],
      available_models: [...snap.models],
      default_model: snap.default_model,
      recommended_model: snap.default_model || null,
      base_url: snap.base_url,
      llm_available: snap.llm_available,
      llm_status_reason: snap.llm_status_reason,
      llm_checked_at: snap.llm_checked_at,
      ...(snap.reason ? { reason: snap.reason, error: snap.reason } : {}),
    };
  }

  async #runProbe(opts = {}) {
    const deps = this.#deps;
    if (deps.db) await migrateLegacyLlmDefault(deps).catch(() => false);
    const cfg = this.#readConfig(opts);
    const now = typeof deps.now === 'function' ? deps.now : Date.now;
    const t0 = now();
    const savedRaw = deps.db ? getAppSetting(deps.db, 'llm_settings', null) : null;
    if (savedRaw && savedRaw.enabled === false && !opts.baseUrl && !opts.base_url && opts.token === undefined) {
      const at = now();
      this.#state = {
        llm_available: false, reason: 'LLM_DISABLED', llm_status_reason: 'LLM_DISABLED',
        models: [], default_model: '', base_url: cfg.base_url, model: cfg.model,
        checked_at: at, llm_checked_at: at, latency_ms: 0,
      };
      const snap = this.getSnapshot();
      if (typeof deps.emit === 'function') deps.emit('llm.status', snap);
      return snap;
    }
    try {
      const models = await this.#fetchModels(cfg, opts);
      const at = now();
      this.#state = {
        llm_available: true, reason: '', llm_status_reason: null, models,
        default_model: pickDefaultModel(models, cfg.model),
        base_url: cfg.base_url, model: cfg.model,
        checked_at: at, llm_checked_at: at, latency_ms: Math.max(0, at - t0),
      };
    } catch (err) {
      const at = now();
      const reason = probeFailureReason(err);
      this.#state = {
        llm_available: false, reason, llm_status_reason: reason,
        models: [], default_model: '',
        base_url: cfg.base_url, model: cfg.model,
        checked_at: at, llm_checked_at: at, latency_ms: Math.max(0, at - t0),
        ...(err?.code ? { code: err.code, timeoutMs: err.timeoutMs, elapsedMs: err.elapsedMs, endpointHost: err.endpointHost } : {}),
      };
    }
    const snap = this.getSnapshot();
    if (typeof deps.emit === 'function') deps.emit('llm.status', snap);
    return snap;
  }

  // URL пробы отличается от сохранённого (или сохранённого нет) -> токен только из Keychain по этому URL.
  #readToken(cfg) {
    const deps = this.#deps;
    const savedUrl = deps.db
      ? str(getAppSetting(deps.db, 'llm_settings', null)?.base_url || readLlmConfig(deps.db, deps.env).base_url)
      : str(deps.baseUrl || deps.env?.MM_LLM_BASE_URL);
    const urlOnly = Boolean(cfg.base_url
      && (!savedUrl || canonicalizeLlmUrl(cfg.base_url) !== canonicalizeLlmUrl(savedUrl)));
    return readLlmTokenWithSource({ ...deps, baseUrl: cfg.base_url }, cfg.base_url, { urlOnly });
  }

  async #fetchModels(cfg, opts = {}) {
    if (!cfg.base_url) throw new Error('LLM_BASE_URL_EMPTY');
    const stopEpoch = this.#stopEpoch;
    const ctrl = new AbortController();
    this.#abortCtrl = ctrl;
    const resolved = opts.token !== undefined
      ? { token: str(opts.token).trim(), source: 'draft' }
      : await this.#readToken(cfg);
    const token = resolved.token;
    if (stopEpoch !== this.#stopEpoch || ctrl.signal.aborted) {
      if (this.#abortCtrl === ctrl) this.#abortCtrl = null;
      throw new Error('LLM_MONITOR_STOPPED');
    }
    // Нелокальный URL без токена: сразу LLM_TOKEN_MISSING, без ожидания таймаута пробы.
    if (!token && resolved.source === 'none' && !isLoopbackLlmUrl(cfg.base_url)) {
      if (this.#abortCtrl === ctrl) this.#abortCtrl = null;
      throw llmError('LLM_TOKEN_MISSING');
    }
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const url = `${cfg.base_url.replace(/[/]+$/, '')}/models`;
    const timeoutMs = Math.min(clampInt(cfg.timeout_ms, 500, 60000, LLM_PROBE_TIMEOUT_MS), LLM_PROBE_TIMEOUT_MS);
    const fetchFn = opts.fetchImpl || this.#deps.llmModelsFetch || this.#deps.fetchImpl;
    const customFetch = fetchFn && fetchFn !== globalThis.fetch ? fetchFn : null;
    const safeFetch = this.#deps.safeLlmFetchImpl || safeLlmFetch;
    const t0 = Date.now();
    const timer = setTimeout(() => ctrl.abort(new Error('LLM_PROBE_TIMEOUT')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      const res = customFetch
        ? await customFetch(url, { method: 'GET', headers, signal: ctrl.signal })
        : await safeFetch(url, { method: 'GET', headers, signal: ctrl.signal }, { timeoutMs });
      if (res && (res.status === 401 || res.status === 403)) throw llmError('LLM_AUTH_ERROR');
      if (!res || res.ok === false) throw new Error(`LLM /models: HTTP ${res ? res.status : 'нет ответа'}`);
      const body = typeof res.json === 'function' ? await res.json() : null;
      const rawList = Array.isArray(body?.data) ? body.data : (Array.isArray(body?.models) ? body.models : []);
      return [...new Set(rawList.map(toModelId).filter(Boolean))].slice(0, LLM_MODELS_LIMIT);
    } catch (err) {
      if (ctrl.signal.aborted || err?.name === 'AbortError' || str(err?.message).includes('LLM_PROBE_TIMEOUT')) {
        const timeoutErr = new Error('LLM_PROBE_TIMEOUT');
        timeoutErr.code = 'LLM_PROBE_TIMEOUT';
        timeoutErr.timeoutMs = timeoutMs;
        timeoutErr.elapsedMs = Math.max(0, Date.now() - t0);
        try { timeoutErr.endpointHost = new URL(cfg.base_url).host; } catch { timeoutErr.endpointHost = ''; }
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      if (this.#abortCtrl === ctrl) this.#abortCtrl = null;
    }
  }
}

// Реестр мониторов на БД (WeakMap, без module-level mutable state вне привязки к владельцу БД).
const sharedMonitors = new WeakMap();

export function getLlmMonitor(deps = {}) {
  if (deps.llmMonitor) return deps.llmMonitor;
  if (!deps.db) return null;
  if (!sharedMonitors.has(deps.db)) sharedMonitors.set(deps.db, new LlmHealthMonitor(deps));
  return sharedMonitors.get(deps.db);
}

export function getLlmStatusSnapshot(deps = {}) {
  const monitor = deps.llmMonitor || (deps.db ? sharedMonitors.get(deps.db) : null);
  return monitor ? monitor.getSnapshot() : initialSnapshot(deps.db ? readLlmConfig(deps.db, deps.env) : null);
}
