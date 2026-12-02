// Настройки LLM и безопасное хранение LLM-токена (secret-store / файл 0600 / memory fallback).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeLlmFetch, assertSafeLlmUrl, isGigaGatewayUrl } from './egress-policy.js';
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
import { clampSummaryPostsLimit, PASSPORT_SUMMARY_DEFAULT } from './passport.js';
import { str, clampInt, fail } from './util.js';

export const GIGAGATEWAY_BASE_URL = 'https://gigagateway.eye.salute.ru/litellm/v1';
export const GIGAGATEWAY_DEFAULT_MODEL = 'web-access/moonshotai/Kimi-K2.6';
const MAX_LLM_TIMEOUT_MS = DEFAULT_ENRICH_TIMEOUT_MS;

const memSecrets = new WeakMap();
const hostKeyPath = () => path.join(os.homedir(), '.config', 'agy-isolated', 'gigagateway.key');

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

function readHostGigaGatewayKey() {
  const file = hostKeyPath();
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) return '';
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

export async function getSecretStore(deps = {}) {
  if (deps?.secretStore) return deps.secretStore;
  try {
    const mod = await import('./secret-store.js');
    if (typeof mod.createSecretStore === 'function') return mod.createSecretStore({ dataDir: deps?.dataDir, env: deps?.env });
    if (typeof mod.getSecret === 'function' || typeof mod.setSecret === 'function') return mod;
  } catch { /* fallback ниже */ }
  return null;
}
export const tokenFile = (deps = {}) => (deps?.dataDir ? path.join(deps.dataDir, 'secrets', 'llm-token') : null);

export async function readLlmTokenWithSource(deps = {}) {
  const store = await getSecretStore(deps);
  const savedStore = store?.getSecret
    ? str(await store.getSecret('llm_token', { dataDir: deps?.dataDir }))
    : (store?.get ? str(await store.get('llm_token')) : '');
  if (savedStore) return { token: savedStore, source: 'saved' };
  const file = tokenFile(deps);
  if (file) {
    try {
      const fromFile = fs.readFileSync(file, 'utf8').trim();
      if (fromFile) return { token: fromFile, source: 'saved' };
    } catch { /* fallback ниже */ }
  }
  const mem = deps?.db ? str(memSecrets.get(deps.db)?.get('llm_token')) : '';
  if (mem) return { token: mem, source: 'saved' };
  const env = deps?.env || {};
  const fromEnv = str(env.MM_LLM_API_KEY || env.GIGAGATEWAY_API_KEY || env.LITELLM_KEY).trim();
  if (fromEnv) return { token: fromEnv, source: 'env' };
  const url = deps?.baseUrl || (deps?.db ? readLlmConfig(deps.db, env).base_url : '');
  if (isGigaGatewayUrl(url) && !deps?.secretStore) {
    const hostKey = readHostGigaGatewayKey();
    if (hostKey) return { token: hostKey, source: 'gigagateway_key_file' };
  }
  return { token: '', source: 'none' };
}

export async function readLlmToken(deps = {}) {
  return (await readLlmTokenWithSource(deps)).token;
}

export async function writeLlmToken(deps = {}, token) {
  const store = await getSecretStore(deps);
  const cleanToken = token === null || token === undefined ? '' : String(token).trim();
  if (!cleanToken) {
    if (store?.deleteSecret) return store.deleteSecret('llm_token', { dataDir: deps?.dataDir });
    if (store?.delete) return store.delete('llm_token');
    const file = tokenFile(deps);
    if (file) try { fs.unlinkSync(file); } catch { /* уже удалён */ }
    if (deps?.db) memSecrets.get(deps.db)?.delete('llm_token');
    return;
  }
  if (store?.setSecret) return store.setSecret('llm_token', cleanToken, { dataDir: deps?.dataDir });
  if (store?.set) return store.set('llm_token', cleanToken);
  const file = tokenFile(deps);
  if (file) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    fs.writeFileSync(file, `${cleanToken}\n`, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } else if (deps?.db) {
    if (!memSecrets.has(deps.db)) memSecrets.set(deps.db, new Map());
    memSecrets.get(deps.db).set('llm_token', cleanToken);
  }
}

function validatePatchEffort(raw, { allowNull = false } = {}) {
  if (allowNull && (raw === null || raw === '')) return null;
  if (typeof raw !== 'string') throw fail(400, 'INVALID_REASONING_EFFORT', 'Некорректный reasoning_effort');
  const norm = raw.trim().toLowerCase();
  const mapped = norm === 'none' ? 'off' : norm;
  if (!REASONING_MODES.includes(mapped)) {
    throw fail(400, 'INVALID_REASONING_EFFORT', `Допустимые значения reasoning_effort: ${REASONING_MODES.join(', ')}`);
  }
  return mapped;
}

const nonEmpty = (value, fallback) => str(value).trim() || fallback;

export function readLlmConfig(db, env = {}) {
  const raw = getAppSetting(db, 'llm_settings', {}) || {};
  const globalEffort = normalizeReasoningEffort(raw.reasoning_effort, { fallback: DEFAULT_GLOBAL_REASONING_EFFORT });
  const searchEffort = normalizeStoredSearchEffort(raw.search_reasoning_effort);
  const effectiveSearchEffort = resolveEffectiveReasoningEffort(globalEffort, searchEffort);
  return {
    enabled: Boolean(raw.enabled), provider: nonEmpty(raw.provider, 'gigagateway'),
    base_url: nonEmpty(raw.base_url, nonEmpty(env.MM_LLM_BASE_URL, GIGAGATEWAY_BASE_URL)),
    model: nonEmpty(raw.model, nonEmpty(env.MM_LLM_MODEL, GIGAGATEWAY_DEFAULT_MODEL)),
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

export async function buildLlmDto(deps = {}) {
  const cfg = readLlmConfig(deps.db, deps.env);
  const { token, source } = await readLlmTokenWithSource({ ...deps, baseUrl: cfg.base_url });
  const hasToken = Boolean(token);
  // SSOT llm_available/reason/checked_at: снимок LlmHealthMonitor (ленивый импорт без цикла).
  const snap = typeof deps.llmMonitor?.getSnapshot === 'function'
    ? deps.llmMonitor.getSnapshot()
    : (await import('./llm-status.js')).getLlmStatusSnapshot(deps);
  const llmAvailable = Boolean(snap.llm_available);
  const llmStatusReason = snap.llm_status_reason ?? (snap.reason || null);
  const llmCheckedAt = snap.llm_checked_at ?? (snap.checked_at || null);
  const ssot = { llm_available: llmAvailable, llm_status_reason: llmStatusReason, llm_checked_at: llmCheckedAt };
  const settings = { ...cfg, has_token: hasToken, token_source: source, ...ssot };
  return { settings, has_token: hasToken, token_source: source, ...ssot };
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
  if (patch.token !== undefined) {
    if (patch.token !== null && typeof patch.token !== 'string') throw fail(400, 'BAD_TOKEN', 'token должен быть строкой или null');
    await writeLlmToken(deps, patch.token);
  }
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
  const token = draftToken || (sameSavedUrl ? await readLlmToken({ ...deps, baseUrl: cfg.base_url }) : '');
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
    const errMsg = res.ok ? undefined : `HTTP ${res.status}${res.status === 401 ? ' — проверьте API-токен' : ''}`;
    return {
      ok: Boolean(res.ok), status: res.status, ...base, available_models: availableModels,
      ...(errMsg ? { error: errMsg } : {}), latency_ms: getTime() - t0,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), ...base, latency_ms: getTime() - t0 };
  }
}
export const patchLlmSettingsHandler = (deps) => async ({ body }) => ({ status: 200, body: await updateLlmConfig(deps, body) });
