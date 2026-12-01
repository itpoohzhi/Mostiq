// Настройки LLM и безопасное хранение LLM-токена (secret-store / файл 0600 / memory fallback).
import fs from 'node:fs';
import path from 'node:path';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { DEFAULT_LLM_BASE_URL } from './llm.js';
import { str, clampInt, fail } from './util.js';

const memSecrets = new WeakMap();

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

export async function readLlmToken(deps = {}) {
  const store = await getSecretStore(deps);
  if (store?.getSecret) return str(await store.getSecret('llm_token', { dataDir: deps?.dataDir }));
  if (store?.get) return str(await store.get('llm_token'));
  const file = tokenFile(deps);
  if (file) { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; } }
  return deps?.db ? str(memSecrets.get(deps.db)?.get('llm_token')) : '';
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

export function readLlmConfig(db, env = {}) {
  const raw = getAppSetting(db, 'llm_settings', {}) || {};
  return {
    enabled: Boolean(raw.enabled), provider: str(raw.provider, 'local'),
    base_url: str(raw.base_url, str(env.MM_LLM_BASE_URL, DEFAULT_LLM_BASE_URL)),
    model: str(raw.model, str(env.MM_LLM_MODEL, 'qwen2.5:7b-instruct')),
    timeout_ms: clampInt(raw.timeout_ms ?? 15000, 500, 120_000, 15000),
  };
}

export async function buildLlmDto(deps = {}) {
  const cfg = readLlmConfig(deps.db, deps.env);
  const hasToken = Boolean(await readLlmToken(deps));
  return { settings: { ...cfg, has_token: hasToken }, has_token: hasToken };
}

export async function updateLlmConfig(deps, body = {}) {
  const { db, env, now = Date.now, emit } = deps;
  const patch = body && typeof body === 'object' ? body : {};
  const cur = readLlmConfig(db, env);
  const nextUrl = str(patch.base_url, cur.base_url);
  const next = {
    enabled: patch.enabled === undefined ? Boolean(cur.enabled || nextUrl.trim()) : Boolean(patch.enabled),
    provider: str(patch.provider, cur.provider), base_url: nextUrl, model: str(patch.model, cur.model),
    timeout_ms: clampInt(patch.timeout_ms ?? cur.timeout_ms, 500, 120_000, cur.timeout_ms),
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

export async function testLlmConfig(deps) {
  const { db, env, now = Date.now } = deps;
  const cfg = readLlmConfig(db, env);
  const token = await readLlmToken(deps);
  const getTime = typeof now === 'function' ? now : () => now;
  const t0 = getTime();
  const base = { base_url: cfg.base_url, model: cfg.model, has_token: Boolean(token) };
  try {
    if (deps.hasCustomLlmClient && typeof deps.llmClient?.test === 'function') {
      const out = await deps.llmClient.test(cfg);
      return { ok: true, ...out, ...base, latency_ms: getTime() - t0 };
    }
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    const fetchFn = deps.fetchImpl || fetch;
    const signal = AbortSignal.timeout(Math.min(cfg.timeout_ms, 5000));
    const res = await fetchFn(`${cfg.base_url.replace(/[/]+$/, '')}/models`, { headers, signal });
    return { ok: res.ok, status: res.status, ...base, latency_ms: getTime() - t0 };
  } catch (err) {
    return { ok: false, error: err.message, ...base, latency_ms: getTime() - t0 };
  }
}
export const patchLlmSettingsHandler = (deps) => async ({ body }) => ({ status: 200, body: await updateLlmConfig(deps, body) });
