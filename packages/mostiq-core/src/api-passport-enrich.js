// POST /api/v1/threads/:id/passport/enrich: LLM-обогащение паспорта; сначала assertLlmReady (чистый 409, без исходящих вызовов).
import { createLlmClient, enrichThread } from './llm.js';
import { readLlmConfig, readLlmToken } from './llm-settings.js';
import { assertLlmReady } from './llm-guard.js';

export const PASSPORT_ENRICH_ROUTES = [
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport\/enrich$/, name: 'enrich' },
];

export function registerPassportEnrichRoutes(deps) {
  const { db, now, emit, env } = deps;
  return {
    enrich: async ({ params, body, req }) => {
      await assertLlmReady(db, deps.llmMonitor, deps);
      const cfg = readLlmConfig(db, env), token = await readLlmToken({ ...deps, baseUrl: cfg.base_url });
      const client = (deps.hasCustomLlmClient && deps.llmClient)
        ? deps.llmClient
        : createLlmClient({ baseUrl: cfg.base_url, model: cfg.model, apiKey: token || env?.MM_LLM_API_KEY, timeoutMs: cfg.timeout_ms, env });
      const result = await enrichThread(db, params[0], {
        client, now: now(), force: body?.force !== false, signal: req?.signal,
        summary_posts_limit: body?.summary_posts_limit ?? body?.summaryPostsLimit,
      });
      emit('passport.enriched', { thread_id: params[0], title_applied: result.title_applied, title_protected: result.title_protected });
      emit('passport.updated', { thread_id: params[0], title_source: result.passport?.title_source || 'llm', title_applied: result.title_applied });
      return { status: 200, body: result };
    },
  };
}
