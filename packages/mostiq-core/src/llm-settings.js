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
import { DEFAULT_LLM_BASE_URL } from './llm.js';
import { str, clampInt, fail } from './util.js';

export const GIGAGATEWAY_BASE_URL = 'https://gigagateway.eye.salute.ru/litellm/v1';
export const GIGAGATEWAY_DEFAULT_MODEL = 'web-access/deepseek/deepseek-v4.1-flash';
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

export function readLlmConfig(db, env = {}) {
  const raw = getAppSetting(db, 'llm_settings', {}) || {};
  const globalEffort = normalizeReasoningEffort(raw.reasoning_effort, { fallback: DEFAULT_GLOBAL_REASONING_EFFORT });
  const searchEffort = normalizeStoredSearchEffort(raw.search_reasoning_effort);
  const effectiveSearchEffort = resolveEffectiveReasoningEffort(globalEffort, searchEffort);
  return {
    enabled: Boolean(raw.enabled), provider: str(raw.provider, 'local'),
    base_url: str(raw.base_url, str(env.MM_LLM_BASE_URL, DEFAULT_LLM_BASE_URL)),
    model: str(raw.model, str(env.MM_LLM_MODEL, 'qwen2.5:7b-instruct')),
    timeout_ms: clampInt(raw.timeout_ms ?? DEFAULT_ENRICH_TIMEOUT_MS, 500, MAX_LLM_TIMEOUT_MS, DEFAULT_ENRICH_TIMEOUT_MS),
    reasoning_effort: globalEffort,
    search_reasoning_effort: searchEffort,
    effective_search_reasoning_effort: effectiveSearchEffort,
    llm_fast_mode: isFastReasoningMode(effectiveSearchEffort),
  };
}

export async function buildLlmDto(deps = {}) {
  const cfg = readLlmConfig(deps.db, deps.env);
  const { token, source } = await readLlmTokenWithSource({ ...deps, baseUrl: cfg.base_url });
  const hasToken = Boolean(token);
  return { settings: { ...cfg, has_token: hasToken, token_source: source }, has_token: hasToken };
}

export async function updateLlmConfig(deps, body = {}) {
  const { db, env, now = Date.now, emit } = deps;
  const patch = body && typeof body === 'object' ? body : {};
  const cur = readLlmConfig(db, env);
  const nextUrl = normalizeLlmBaseUrl(str(patch.base_url, cur.base_url));
  const nextEffort = Object.hasOwn(patch, 'reasoning_effort')
    ? validatePatchEffort(patch.reasoning_effort, { allowNull: false })
    : cur.reasoning_effort;
  const nextSearchEffort = Object.hasOwn(patch, 'search_reasoning_effort')
    ? validatePatchEffort(patch.search_reasoning_effort, { allowNull: true })
    : cur.search_reasoning_effort;
  const next = {
    enabled: patch.enabled === undefined ? Boolean(cur.enabled || nextUrl.trim()) : Boolean(patch.enabled),
    provider: str(patch.provider, cur.provider), base_url: nextUrl, model: str(patch.model, cur.model),
    timeout_ms: clampInt(patch.timeout_ms ?? cur.timeout_ms, 500, MAX_LLM_TIMEOUT_MS, cur.timeout_ms),
    reasoning_effort: nextEffort,
    search_reasoning_effort: nextSearchEffort,
  };
  if (Object.hasOwn(patch, 'token')) {
    if (patch.token !== null && typeof patch.token !== 'string') throw fail(400, 'BAD_TOKEN', 'token должен быть строкой или null');
    await writeLlmToken(deps, patch.token);
  }
  setAppSetting(db, 'llm_settings', next, typeof now === 'function' ? now() : now);
  const dto = await buildLlmDto(deps);
  if (typeof emit === 'function') emit('settings.updated', { scope: 'llm', ...dto.settings });
  return dto;
}

export async function testLlmConfig(deps, body = {}) {
  const { db, env, now = Date.now } = deps;
  const patch = body && typeof body === 'object' ? body : {};
  const saved = readLlmConfig(db, env);
  const savedCanonical = normalizeOrNull(saved.base_url);
  const cfg = {
    base_url: normalizeLlmBaseUrl(str(patch.base_url, saved.base_url)),
    model: str(patch.model, saved.model),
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
      const out = await deps.llmClient.test(cfg);
      return { ok: true, ...out, ...base, latency_ms: getTime() - t0 };
    }
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const url = `${cfg.base_url.replace(/[/]+$/, '')}/models`;
    const timeoutMs = Math.min(cfg.timeout_ms, 10000);
    const res = deps.fetchImpl
      ? await deps.fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) })
      : await safeLlmFetch(url, { method: 'GET', headers }, { timeoutMs });
    let availableModels = [];
    if (res.ok && typeof res.json === 'function') {
      try {
        const bodyJson = await res.json();
        if (Array.isArray(bodyJson?.data)) {
          availableModels = bodyJson.data.map((m) => str(m?.id)).filter(Boolean).slice(0, 30);
        }
      } catch { /* non-JSON models list */ }
    }
    const errMsg = res.ok ? undefined : `HTTP ${res.status}${res.status === 401 ? ' — проверьте API-токен' : ''}`;
    return {
      ok: Boolean(res.ok), status: res.status, ...base,
      available_models: availableModels,
      ...(errMsg ? { error: errMsg } : {}),
      latency_ms: getTime() - t0,
    };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), ...base, latency_ms: getTime() - t0 };
  }
}
export const patchLlmSettingsHandler = (deps) => async ({ body }) => ({ status: 200, body: await updateLlmConfig(deps, body) });
