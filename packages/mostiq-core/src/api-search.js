// GET /api/v1/search: FTS (llm=0, мгновенно) и FTS + LLM-ассистент (llm=1) с гидратацией авторов и структурным llm_error.
import { enrichSearchResult } from './inbox.js';
import { search } from './search.js';
import { redactMessage } from './search-assist.js';
import { FTS_LLM_FIELDS } from './search-llm-retrieval.js';
import { hybridSearch } from './search-hybrid.js';
import { createEmbeddingsClient } from './embeddings-client.js';
import { missingUserIds, flattenHits } from './search-context.js';
import { ensureMissingUsersInDb } from './mm-user-hydrate.js';
import { createLlmClient } from './llm.js';
import { readLlmToken, readLlmConfig } from './llm-settings.js';
import { getAppSetting } from './notification-settings.js';
import { str, clampInt } from './util.js';

export const SEARCH_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/search$/, name: 'search' },
];

const HYDRATE_BUDGET_MS = 1500;
const DEFAULT_TIMEOUT_MS = 25_000;
const MAX_TIMEOUT_MS = 30_000;

const REASON_TEXT = {
  LLM_DISABLED: 'LLM-ассистент отключён в настройках',
  LLM_NO_BASE_URL: 'Не настроен адрес LLM-сервиса',
  LLM_NO_MODEL: 'Не настроена модель LLM',
  LLM_NO_TOKEN: 'Не задан токен LLM-сервиса',
};

// Бюджетная гидратация авторов: любая ошибка/таймаут не фатальны (fail-open при офлайн MM).
async function hydrateAuthors(deps, groups) {
  const info = { requested: 0, resolved: 0, timed_out: false };
  let ids = [];
  try { ids = missingUserIds(deps.db, groups); } catch { return info; }
  info.requested = ids.length;
  if (!ids.length) return info;
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), HYDRATE_BUDGET_MS); });
  try {
    const added = await Promise.race([
      ensureMissingUsersInDb(deps.db, deps.dataDir, ids, { fetchImpl: deps.fetchImpl, timeoutMs: HYDRATE_BUDGET_MS }),
      deadline,
    ]);
    if (added === 'timeout') info.timed_out = true;
    else info.resolved = Number(added) || 0;
  } catch { /* fail-open: поиск продолжается без гидратации */ } finally {
    clearTimeout(timer);
  }
  return info;
}

// Конфигурация LLM для поиска: ключ keychain зависит от base_url; enabled по умолчанию true (как у enrich/chat).
async function resolveLlm(deps) {
  const { db, env } = deps;
  const cfg = readLlmConfig(db, env);
  const saved = getAppSetting(db, 'llm_settings', {}) || {};
  const timeoutMs = Math.min(Number(cfg.timeout_ms) || DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const base = { cfg, timeoutMs, client: null, embedClient: deps.embedClient || null, reason: null };
  if (deps.hasCustomLlmClient && deps.llmClient) return { ...base, client: deps.llmClient };
  const token = (await readLlmToken({ ...deps, baseUrl: cfg.base_url })) || str(env?.MM_LLM_API_KEY);
  const reason = saved.enabled === false ? 'LLM_DISABLED'
    : !cfg.base_url ? 'LLM_NO_BASE_URL'
      : !cfg.model ? 'LLM_NO_MODEL'
        : !token ? 'LLM_NO_TOKEN' : null;
  if (reason) return { ...base, reason };
  const common = {
    baseUrl: cfg.base_url, apiKey: token, env: deps.env ?? process.env,
    fetchImpl: deps.fetchImpl ?? globalThis.fetch, lookupImpl: deps.lookupImpl,
  };
  const client = createLlmClient({
    ...common, model: cfg.model, timeoutMs, reasoningEffort: cfg.effective_search_reasoning_effort,
  });
  const embedClient = deps.embedClient || createEmbeddingsClient({ ...common, db, dataDir: deps.dataDir });
  return { ...base, client, embedClient };
}

const offFields = FTS_LLM_FIELDS;

export function registerSearchRoutes(deps) {
  const { db } = deps;
  return {
    search: async ({ query, req }) => {
      const useLlm = ['1', 'true', 'yes'].includes(str(query.get('llm')).toLowerCase());
      const q = query.get('q') || '', channelId = query.get('channel_id') || null;
      const opts = { limit: clampInt(query.get('limit') ?? 30, 1, 200, 30), channelId, signal: req?.signal };
      const tFts0 = Date.now();
      let res = search(db, q, opts);
      const ftsMs = Math.max(0, Date.now() - tFts0);
      const hydration = await hydrateAuthors(deps, res.groups);
      // Авторы появились в users — повторное (дешёвое, локальное) обогащение, чтобы имена попали в ответ.
      if (hydration.resolved > 0) res = search(db, q, opts);
      let llm = { ...offFields };
      let timings = { fts_ms: ftsMs, embed_ms: 0, vec_ms: 0, llm_ms: 0 };
      // Клиент уже оборвал запрос (server.js: req.signal) — исходящий LLM-вызов не стартуем.
      if (useLlm && !req?.signal?.aborted) {
        const { cfg, timeoutMs, client, embedClient, reason } = await resolveLlm(deps);
        if (reason) {
          llm = { ...offFields, llm_status: 'disabled', llm_error: { code: reason, message: REASON_TEXT[reason] } };
        } else {
          try {
            const out = await hybridSearch({
              db, query: q, searchResult: res, llmClient: client, embedClient, searchFn: search, channelId, timeoutMs,
              hydrate: (groups) => hydrateAuthors(deps, groups), ftsMs,
              fastMode: cfg.llm_fast_mode, reasoningEffort: cfg.effective_search_reasoning_effort, signal: req?.signal,
            });
            res = out;
            if (out.timings) timings = out.timings;
            llm = { llm_status: out.llm_status, llm_mode: out.llm_mode, llm_answer: out.llm_answer ?? null, llm_error: out.llm_error ?? null,
              llm_latency_ms: out.llm_latency_ms ?? null, llm_model: out.llm_model ?? client?.model ?? cfg.model,
              expanded_query: out.expanded_query ?? null, llm_fast_mode: out.llm_fast_mode, llm_queries: out.llm_queries ?? [],
              llm_candidates_count: out.llm_candidates_count ?? 0, llm_selected_count: out.llm_selected_count ?? 0,
              ...(out.llm_note ? { llm_note: out.llm_note } : {}),
              ...(out.llm_dropped_unknown_ids ? { llm_dropped_unknown_ids: out.llm_dropped_unknown_ids } : {}) };
          } catch (err) {
            // 500 из-за LLM невозможен: любая неожиданная ошибка превращается в fallback + llm_error.
            llm = { ...offFields, llm_status: 'fallback', llm_error: { code: 'LLM_NETWORK', message: redactMessage(err?.message) } };
          }
        }
      }
      const enriched = enrichSearchResult(db, res, { useLlm });
      const metaByPost = new Map();
      for (const g of enriched.groups || []) for (const m of g.matches || []) if (m.post_id) metaByPost.set(m.post_id, m);
      const hits = flattenHits(enriched.groups).map((h) => {
        const m = metaByPost.get(h.post_id);
        return m?.matched_by ? { ...h, matched_by: m.matched_by, ...(m.rrf_score != null ? { rrf_score: m.rrf_score } : {}) } : h;
      });
      return { status: 200, body: { ...enriched, ...llm, timings, hits, hydration } };
    },
  };
}
