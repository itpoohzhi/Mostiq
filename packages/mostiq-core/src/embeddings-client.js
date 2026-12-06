// Клиент эмбеддингов (/v1/embeddings) и быстрое Int8-квантование / косинусное сходство (UX-v21 REQ-07).
import { safeLlmFetch, assertSafeLlmUrl } from './egress-policy.js';
import { readLlmConfig, readLlmToken } from './llm-settings.js';
import { canonicalizeLlmUrl } from './keychain-darwin.js';
import { DEFAULT_LLM_BASE_URL, isLoopbackLlmUrl } from './llm-defaults.js';
import { createDeadlineBudget, redactSecrets } from './llm-reasoning.js';
import { getAppSetting } from './notification-settings.js';
import { str, num, fail } from './util.js';

export const DEFAULT_EMBEDDING_MODEL = 'web-access/Qwen/Qwen3-Embedding-0.6B';
export const SUPPORTED_EMBEDDING_MODELS = Object.freeze([
  'web-access/Qwen/Qwen3-Embedding-0.6B',
  'web-access/BAAI/bge-m3',
]);
export const QUERY_EMBED_TIMEOUT_MS = 6_000;
export const BATCH_EMBED_TIMEOUT_MS = 15_000;

export const isEmbeddingModel = (id) => /embed|bge-m3/i.test(str(id));

export function formatQueryForEmbedding(query, model = DEFAULT_EMBEDDING_MODEL) {
  const q = str(query).trim();
  if (!q) return '';
  if (/qwen3-embedding/i.test(str(model))) {
    return `Instruct: Given a corporate chat search query, retrieve relevant messages and threads\nQuery: ${q}`;
  }
  return q;
}

/** L2-нормализация вектора в Float32Array. */
export function normalizeFloat32(input) {
  const len = input?.length || 0;
  const out = new Float32Array(len);
  let sumSq = 0;
  for (let i = 0; i < len; i += 1) {
    const v = Number(input[i]) || 0;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 0) {
    const inv = 1 / norm;
    for (let i = 0; i < len; i += 1) out[i] *= inv;
  }
  return out;
}

/** Симметричное квантование L2-нормализованного вектора в signed Int8 Buffer. */
export function quantizeInt8(floatVec) {
  const norm = normalizeFloat32(floatVec);
  const dims = norm.length;
  let maxAbs = 0;
  for (let i = 0; i < dims; i += 1) {
    const a = Math.abs(norm[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 0 ? maxAbs / 127 : 1e-7;
  const invScale = 1 / scale;
  const buf = Buffer.allocUnsafe(dims);
  const view = new Int8Array(buf.buffer, buf.byteOffset, dims);
  for (let i = 0; i < dims; i += 1) {
    const q = Math.round(norm[i] * invScale);
    view[i] = q > 127 ? 127 : (q < -127 ? -127 : q);
  }
  return { vec: buf, scale, dims };
}

/** Косинусное сходство нормализованного Float32-запроса и квантованного Int8-вектора. */
export function cosineInt8(queryFloatNorm, vecBuf, scale) {
  if (!queryFloatNorm || !vecBuf || vecBuf.byteLength !== queryFloatNorm.length) return 0;
  const int8 = new Int8Array(vecBuf.buffer, vecBuf.byteOffset, vecBuf.byteLength);
  let dot = 0;
  for (let i = 0; i < int8.length; i += 1) {
    dot += queryFloatNorm[i] * int8[i];
  }
  return dot * scale;
}

export function createEmbeddingsClient({
  db, dataDir, baseUrl, apiKey, model, fetchImpl, lookupImpl,
  env = process.env, queryTimeoutMs = QUERY_EMBED_TIMEOUT_MS, batchTimeoutMs = BATCH_EMBED_TIMEOUT_MS, tokenDeps = {},
} = {}) {
  const appCfg = db ? (getAppSetting(db, 'llm_settings', {}) || {}) : {};
  const cfg = db ? readLlmConfig(db, env) : null;
  const resolvedUrl = str(baseUrl || appCfg.base_url || cfg?.base_url || env.MM_LLM_BASE_URL || DEFAULT_LLM_BASE_URL);
  const url = assertSafeLlmUrl(resolvedUrl);
  const base = url.toString().replace(/\/+$/, '');
  const defaultModel = str(model || DEFAULT_EMBEDDING_MODEL);

  const readKey = async () => {
    if (apiKey !== undefined) return str(apiKey);
    const saved = str(cfg?.base_url);
    const urlOnly = Boolean(saved ? canonicalizeLlmUrl(base) !== canonicalizeLlmUrl(saved) : baseUrl);
    return readLlmToken({ ...tokenDeps, db, dataDir, env, baseUrl: base }, base, { urlOnly });
  };

  async function embedTexts(texts, { isQuery = false, model: callModel, signal = null, timeoutMs = null } = {}) {
    const list = (Array.isArray(texts) ? texts : [texts]).map((t) => str(t).trim()).filter(Boolean);
    if (!list.length) return [];
    const activeModel = str(callModel || defaultModel);
    const input = isQuery ? list.map((q) => formatQueryForEmbedding(q, activeModel)) : list;
    const key = await readKey();
    if (!key && !isLoopbackLlmUrl(base)) {
      throw fail(401, 'LLM_NO_TOKEN', 'Не задан токен для сервиса эмбеддингов');
    }
    const headers = { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) };
    const effectiveTimeout = num(timeoutMs, isQuery ? queryTimeoutMs : batchTimeoutMs);
    const budget = createDeadlineBudget(effectiveTimeout, signal);
    try {
      const response = await safeLlmFetch(`${base}/embeddings`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: activeModel, input }),
        signal: budget.signal,
      }, { fetchImpl, lookupImpl, timeoutMs: budget.remainingMs() });
      if (!response || response.ok === false) {
        const errDetail = response && typeof response.text === 'function' ? await response.text().catch(() => '') : '';
        const clean = redactSecrets(errDetail).slice(0, 160);
        throw fail(502, 'LLM_HTTP_ERROR', `Embeddings HTTP ${response ? response.status : 'нет ответа'}${clean ? `: ${clean}` : ''}`);
      }
      const data = await response.json();
      const rows = Array.isArray(data?.data) ? [...data.data].sort((a, b) => num(a.index) - num(b.index)) : [];
      if (rows.length !== input.length) {
        throw fail(502, 'LLM_EMPTY_RESPONSE', 'Некорректный ответ /embeddings');
      }
      return rows.map((r) => normalizeFloat32(r.embedding));
    } catch (err) {
      if ((err?.name === 'AbortError' || err?.code === 'ABORT_ERR') && budget.signal.aborted && !signal?.aborted) {
        throw fail(504, 'LLM_TIMEOUT', `Таймаут эмбеддинга (${effectiveTimeout} мс)`);
      }
      throw err;
    } finally {
      budget.cleanup();
    }
  }

  return {
    baseUrl: base,
    model: defaultModel,
    embedTexts,
    async embedQuery(query, opts = {}) {
      const vecs = await embedTexts([query], { ...opts, isQuery: true });
      return vecs[0] || null;
    },
  };
}
