// Настройки LLM (дефолт — GigaChat через Cloud.ru) и безопасное хранение токена (Keychain key=URL / env / файл 0600).
import { safeLlmFetch, assertSafeLlmUrl } from './egress-policy.js';
import { canonicalizeLlmUrl, normalizeKeychainUrlKey } from './keychain-darwin.js';
import {
  CLOUDRU_BASE_URL,
  CLOUDRU_DEFAULT_MODEL,
  DEFAULT_LLM_PROVIDER,
  GIGAGATEWAY_BASE_URL,
  GIGAGATEWAY_DEFAULT_MODEL,
} from './llm-defaults.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import {
  DEFAULT_GLOBAL_REASONING_EFFORT,
  DEFAULT_ENRICH_TIMEOUT_MS,
  REASONING_MODES,
  normalizeReasoningEffort,
  normalizeStoredSearchEffort,
  resolveEffectiveReasoningEffort,
  isFastReasoningMode,
} from './llm-reasoning.js';
import {
  bindLegacyTokenToUrl, canUseKeychain, getSecretStore, readTokenForUrl, tokenFile, writeTokenForUrl,
} from './llm-token.js';
import { clampSummaryPostsLimit, PASSPORT_SUMMARY_DEFAULT } from './passport.js';
import { str, clampInt, fail } from './util.js';

export {
  CLOUDRU_BASE_URL, CLOUDRU_DEFAULT_MODEL, GIGAGATEWAY_BASE_URL, GIGAGATEWAY_DEFAULT_MODEL, DEFAULT_LLM_PROVIDER,
  getSecretStore, tokenFile,
};
const MAX_LLM_TIMEOUT_MS = 180000;

function normalizeLlmBaseUrl(rawUrl) {
  return assertSafeLlmUrl(String(rawUrl || '').trim()).toString().replace(/\/+$/, '');
}

function normalizeOrNull(rawUrl) {
  try {
    return normalizeLlmBaseUrl(rawUrl);
  } catch {
    return null;
  }
}

const nonEmpty = (value, fallback) => str(value).trim() || fallback;

export function readLlmConfig(db, env = {}) {
  const raw = getAppSetting(db, 'llm_settings', {}) || {};
  const globalEffort = normalizeReasoningEffort(raw.reasoning_effort, { fallback: DEFAULT_GLOBAL_REASONING_EFFORT });
  const searchEffort = normalizeStoredSearchEffort(raw.search_reasoning_effort);
  const effectiveSearchEffort = resolveEffectiveReasoningEffort(globalEffort, searchEffort);
  return {
    enabled: Boolean(raw.enabled), provider: nonEmpty(raw.provider, DEFAULT_LLM_PROVIDER),
    base_url: nonEmpty(raw.base_url, nonEmpty(env.MM_LLM_BASE_URL, CLOUDRU_BASE_URL)),
    model: nonEmpty(raw.model, nonEmpty(env.MM_LLM_MODEL, CLOUDRU_DEFAULT_MODEL)),
    timeout_ms: clampInt(raw.timeout_ms ?? DEFAULT_ENRICH_TIMEOUT_MS, 500, MAX_LLM_TIMEOUT_MS, DEFAULT_ENRICH_TIMEOUT_MS),
    reasoning_effort: globalEffort,
    search_reasoning_effort: searchEffort,
    effective_search_reasoning_effort: effectiveSearchEffort,
    llm_fast_mode: isFastReasoningMode(effectiveSearchEffort),
    auto_enrich_enabled: Boolean(raw.auto_enrich_enabled),
    auto_enrich_interval_min: clampInt(raw.auto_enrich_interval_min ?? 30, 1, 1440, 30),
    search_assist_enabled: Boolean(raw.search_assist_enabled),
    passport_summary_posts: clampSummaryPostsLimit(raw.passport_summary_posts, PASSPORT_SUMMARY_DEFAULT),
  };
}

// URL эндпоинта для поиска токена: явный аргумент -> deps.baseUrl -> сохранённая конфигурация.
function resolveTokenUrl(deps, baseUrl) {
  const explicit = str(baseUrl ?? deps?.baseUrl).trim();
  if (explicit) return explicit;
  return deps?.db ? readLlmConfig(deps.db, deps?.env || {}).base_url : '';
}

export async function readLlmTokenWithSource(deps = {}, baseUrl, opts = {}) {
  return readTokenForUrl(deps, resolveTokenUrl(deps, baseUrl), opts);
}

export async function readLlmToken(deps = {}, baseUrl, opts = {}) {
  return (await readLlmTokenWithSource(deps, baseUrl, opts)).token;
}

export async function writeLlmToken(deps = {}, token, { baseUrl } = {}) {
  return writeTokenForUrl(deps, token, resolveTokenUrl(deps, baseUrl));
}

/**
 * Безопасная миграция старого дефолта: сохранён GigaGateway, но токена под него нет ни в одном
 * источнике (Keychain/env/файл/secretStore) и не задан MM_LLM_BASE_URL -> переключаем на Cloud.ru.
 */
export async function migrateLegacyLlmDefault(deps = {}) {
  const { db, env = {}, now = Date.now } = deps;
  if (!db || str(env.MM_LLM_BASE_URL).trim()) return false;
  const raw = getAppSetting(db, 'llm_settings', null);
  if (!raw || normalizeOrNull(raw.base_url) !== GIGAGATEWAY_BASE_URL) return false;
  const { source } = await readTokenForUrl(deps, GIGAGATEWAY_BASE_URL);
  if (source !== 'none') return false;
  setAppSetting(db, 'llm_settings', {
    ...raw, provider: DEFAULT_LLM_PROVIDER, base_url: CLOUDRU_BASE_URL, model: CLOUDRU_DEFAULT_MODEL,
  }, typeof now === 'function' ? now() : now);
  return true;
}

function validatePatchEffort(raw, { allowNull = false } = {}) {
  if (allowNull && (raw === null || raw === '')) return null;
  if (typeof raw !== 'string') throw fail(400, 'INVALID_REASONING_EFFORT', 'Некорректный reasoning_effort');
  const norm = raw.trim().toLowerCase();
  const mapped = norm === 'none' ? 'off' : (norm === 'minimal' ? 'low' : norm);
  if (!REASONING_MODES.includes(mapped)) {
    throw fail(400, 'INVALID_REASONING_EFFORT', `Допустимые значения reasoning_effort: ${REASONING_MODES.join(', ')}`);
  }
  return mapped;
}

export async function buildLlmDto(deps = {}) {
  await migrateLegacyLlmDefault(deps);
  const cfg = readLlmConfig(deps.db, deps.env);
  const { token, source } = await readLlmTokenWithSource(deps, cfg.base_url);
  const hasToken = Boolean(token);
  // SSOT llm_available/reason/checked_at: снимок LlmHealthMonitor (ленивый импорт без цикла).
  const snap = typeof deps.llmMonitor?.getSnapshot === 'function'
    ? deps.llmMonitor.getSnapshot()
    : (await import('./llm-status.js')).getLlmStatusSnapshot(deps);
  const llmAvailable = Boolean(snap.llm_available);
  const llmStatusReason = snap.llm_status_reason ?? (snap.reason || null);
  const llmCheckedAt = snap.llm_checked_at ?? (snap.checked_at || null);
  const ssot = { llm_available: llmAvailable, llm_status_reason: llmStatusReason, llm_checked_at: llmCheckedAt };
  const keychain = {
    keychain_key: normalizeKeychainUrlKey(cfg.base_url),
    keychain_supported: canUseKeychain(deps),
  };
  const settings = { ...cfg, has_token: hasToken, token_source: source, ...keychain, ...ssot };
  return { settings, has_token: hasToken, token_source: source, ...keychain, ...ssot };
}

export async function updateLlmConfig(deps, body = {}) {
  const { db, env, now = Date.now, emit } = deps;
  const patch = body && typeof body === 'object' ? body : {};
  const cur = readLlmConfig(db, env);
  const nextUrl = normalizeLlmBaseUrl(nonEmpty(patch.base_url, cur.base_url));
  const nextEffort = Object.hasOwn(patch, 'reasoning_effort')
    ? validatePatchEffort(patch.reasoning_effort, { allowNull: false })
    : cur.reasoning_effort;
  const nextSearchEffort = Object.hasOwn(patch, 'search_reasoning_effort')
    ? validatePatchEffort(patch.search_reasoning_effort, { allowNull: true })
    : cur.search_reasoning_effort;
  const next = {
    enabled: patch.enabled === undefined ? Boolean(cur.enabled || nextUrl.trim()) : Boolean(patch.enabled),
    provider: nonEmpty(patch.provider, cur.provider), base_url: nextUrl, model: nonEmpty(patch.model, cur.model),
    timeout_ms: clampInt(patch.timeout_ms ?? cur.timeout_ms, 500, MAX_LLM_TIMEOUT_MS, cur.timeout_ms),
    reasoning_effort: nextEffort, search_reasoning_effort: nextSearchEffort,
    auto_enrich_enabled: patch.auto_enrich_enabled === undefined ? cur.auto_enrich_enabled : Boolean(patch.auto_enrich_enabled),
    auto_enrich_interval_min: clampInt(patch.auto_enrich_interval_min ?? cur.auto_enrich_interval_min, 1, 1440, cur.auto_enrich_interval_min),
    search_assist_enabled: patch.search_assist_enabled === undefined ? cur.search_assist_enabled : Boolean(patch.search_assist_enabled),
    passport_summary_posts: clampSummaryPostsLimit(patch.passport_summary_posts, cur.passport_summary_posts),
  };
  // Сначала валидация типа: невалидный патч не должен мутировать привязки.
  if (patch.token !== undefined && patch.token !== null && typeof patch.token !== 'string') throw fail(400, 'BAD_TOKEN', 'token должен быть строкой или null');
  // Смена URL (с новым token или без): непривязанные бэкенды (в т.ч. read-only secretStore) закрепляются за прежним URL.
  // Нечитаемый/слишком длинный для Keychain URL канонизируется без лимита; без канона — fail-closed ('__revoked__').
  const curBind = canonicalizeLlmUrl(cur.base_url);
  const nextBind = canonicalizeLlmUrl(nextUrl);
  if (!curBind || !nextBind || curBind !== nextBind) await bindLegacyTokenToUrl(deps, curBind || '__revoked__');
  if (patch.token !== undefined) await writeLlmToken(deps, patch.token, { baseUrl: nextUrl });
  // Смена пресета без явного token не стирает сохранённый токен.
  setAppSetting(db, 'llm_settings', next, typeof now === 'function' ? now() : now);
  const dto = await buildLlmDto(deps);
  if (typeof emit === 'function') emit('settings.updated', { scope: 'llm', ...dto.settings });
  if (typeof deps.llmMonitor?.probe === 'function') void deps.llmMonitor.probe().catch(() => {});
  return dto;
}

async function extractAvailableModels(res) {
  if (!res?.ok || typeof res.json !== 'function') return [];
  try {
    const bodyJson = await res.json();
    const raw = Array.isArray(bodyJson?.data) ? bodyJson.data : (Array.isArray(bodyJson?.models) ? bodyJson.models : []);
    return raw.map((m) => str(typeof m === 'string' ? m : m?.id).trim()).filter(Boolean).slice(0, 30);
  } catch { return []; }
}

export async function testLlmConfig(deps, body = {}) {
  const { db, env, now = Date.now } = deps;
  const patch = body && typeof body === 'object' ? body : {};
  const saved = readLlmConfig(db, env);
  const savedCanonical = normalizeOrNull(saved.base_url);
  const cfg = {
    base_url: normalizeLlmBaseUrl(nonEmpty(patch.base_url, saved.base_url)),
    model: nonEmpty(patch.model, saved.model),
    timeout_ms: clampInt(patch.timeout_ms ?? saved.timeout_ms, 500, MAX_LLM_TIMEOUT_MS, saved.timeout_ms),
  };
  const draftToken = typeof patch.token === 'string' ? patch.token.trim() : '';
  const sameSavedUrl = savedCanonical !== null && cfg.base_url === savedCanonical;
  // Для изменённого URL берём токен только из Keychain по этому URL (env/файл на чужой хост не уходят).
  const token = draftToken
    || (await readLlmTokenWithSource(deps, cfg.base_url, { urlOnly: !sameSavedUrl })).token;
  const getTime = typeof now === 'function' ? now : () => now;
  const t0 = getTime();
  const base = { base_url: cfg.base_url, model: cfg.model, has_token: Boolean(token) };
  try {
    if (deps.hasCustomLlmClient && typeof deps.llmClient?.test === 'function') {
      return { ok: true, ...(await deps.llmClient.test(cfg)), ...base, latency_ms: getTime() - t0 };
    }
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const url = `${cfg.base_url.replace(/[/]+$/, '')}/models`;
    const timeoutMs = Math.min(cfg.timeout_ms, 10000);
    const res = deps.fetchImpl
      ? await deps.fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
      : await safeLlmFetch(url, { method: 'GET', headers }, { timeoutMs });
    const availableModels = await extractAvailableModels(res);
    const authFail = res.status === 401 || res.status === 403;
    const errMsg = res.ok ? undefined : `HTTP ${res.status}${authFail ? ' — проверьте API-токен' : ''}`;
    return {
      ok: Boolean(res.ok), status: res.status, ...base, available_models: availableModels,
      ...(errMsg ? { error: errMsg } : {}), ...(authFail ? { reason: 'LLM_AUTH_ERROR' } : {}),
      latency_ms: getTime() - t0,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), ...base, latency_ms: getTime() - t0 };
  }
}
export const patchLlmSettingsHandler = (deps) => async ({ body }) => ({ status: 200, body: await updateLlmConfig(deps, body) });
