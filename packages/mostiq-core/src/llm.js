import { readLlmToken, hasLlmToken, writeLlmToken, deleteLlmToken } from './secret-store.js';
import { safeLlmFetch, assertSafeLlmUrl } from './egress-policy.js';
import { getAppSetting } from './notification-settings.js';
import {
  DEFAULT_GLOBAL_REASONING_EFFORT,
  DEFAULT_ENRICH_TIMEOUT_MS,
  normalizeReasoningEffort,
  resolveEffectiveReasoningEffort,
  toWireReasoningEffort,
  isEffortHttp400Error,
  createEffortStripCache,
  redactSecrets,
  createDeadlineBudget,
} from './llm-reasoning.js';
import {
  applyLlmSuggestion, ensurePassport, getPassport, setLastEnrichedPostSeq, PASSPORT_STATUSES,
} from './passport.js';
import { hasUsersTable } from './passport-auto.js';
import { resolveDataDir } from './paths.js';
import { str, num, preview, toStringArray, fail } from './util.js';

const sharedStripCache = createEffortStripCache();

export const DEFAULT_LLM_URL = 'http://127.0.0.1:1234/v1';
export const DEFAULT_LLM_BASE_URL = DEFAULT_LLM_URL;
export { assertSafeLlmUrl as assertLoopback };

function ensureConfigTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS llm_config (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    base_url TEXT NOT NULL DEFAULT '${DEFAULT_LLM_URL}',
    model TEXT NOT NULL DEFAULT 'local-model',
    auto_enrich_enabled INTEGER NOT NULL DEFAULT 0,
    auto_enrich_interval_min INTEGER NOT NULL DEFAULT 30,
    search_assist_enabled INTEGER NOT NULL DEFAULT 0
  )`);
}

function configRow(db) {
  ensureConfigTable(db);
  return db.prepare('SELECT * FROM llm_config WHERE id=1').get()
    || { base_url: DEFAULT_LLM_URL, model: 'local-model', auto_enrich_enabled: 0,
      auto_enrich_interval_min: 30, search_assist_enabled: 0 };
}

export function getLlmConfig(db, dataDir) {
  const row = configRow(db);
  const dir = dataDir || resolveDataDir();
  return {
    base_url: str(row.base_url, DEFAULT_LLM_URL),
    model: str(row.model, 'local-model'),
    auto_enrich_enabled: !!num(row.auto_enrich_enabled),
    auto_enrich_interval_min: num(row.auto_enrich_interval_min, 30),
    search_assist_enabled: !!num(row.search_assist_enabled),
    has_token: hasLlmToken(dir),
  };
}

export function saveLlmConfig(db, dataDir, patch = {}) {
  const current = getLlmConfig(db, dataDir);
  const baseUrl = patch.base_url ?? patch.baseUrl ?? current.base_url;
  assertSafeLlmUrl(baseUrl);
  const values = {
    base_url: String(baseUrl),
    model: str(patch.model, current.model),
    auto_enrich_enabled: patch.auto_enrich_enabled === undefined
      ? Number(current.auto_enrich_enabled) : Number(!!patch.auto_enrich_enabled),
    auto_enrich_interval_min: num(patch.auto_enrich_interval_min, current.auto_enrich_interval_min),
    search_assist_enabled: patch.search_assist_enabled === undefined
      ? Number(current.search_assist_enabled) : Number(!!patch.search_assist_enabled),
  };
  db.prepare(`INSERT INTO llm_config
    (id,base_url,model,auto_enrich_enabled,auto_enrich_interval_min,search_assist_enabled)
    VALUES(1,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET base_url=excluded.base_url,model=excluded.model,
      auto_enrich_enabled=excluded.auto_enrich_enabled,
      auto_enrich_interval_min=excluded.auto_enrich_interval_min,
      search_assist_enabled=excluded.search_assist_enabled`)
    .run(values.base_url, values.model, values.auto_enrich_enabled,
      values.auto_enrich_interval_min, values.search_assist_enabled);

  if (patch.token !== undefined || patch.api_key !== undefined) {
    writeLlmToken(dataDir, patch.token ?? patch.api_key);
  }
  if (patch.delete_token) deleteLlmToken(dataDir);
  return getLlmConfig(db, dataDir);
}

function endpoint(base, suffix) {
  return `${String(base).replace(/\/+$/, '')}/${suffix}`;
}

export function createLlmClient({
  db, dataDir, baseUrl, apiKey, model, fetchImpl, lookupImpl,
  timeoutMs, env = process.env, stripCache = sharedStripCache, reasoningEffort = null,
} = {}) {
  const legacyCfg = db ? getLlmConfig(db, dataDir) : null;
  const appCfg = db ? (getAppSetting(db, 'llm_settings', {}) || {}) : {};
  const resolvedUrl = str(baseUrl || appCfg.base_url || legacyCfg?.base_url || env.MM_LLM_BASE_URL || DEFAULT_LLM_URL);
  const url = assertSafeLlmUrl(resolvedUrl);
  const base = url.toString().replace(/\/+$/, '');
  const key = apiKey === undefined
    ? (dataDir ? readLlmToken(dataDir) : '') : str(apiKey);
  const resolvedModel = str(model || appCfg.model || legacyCfg?.model || env.MM_LLM_MODEL || 'local-model');
  const globalEffort = normalizeReasoningEffort(appCfg.reasoning_effort, { fallback: DEFAULT_GLOBAL_REASONING_EFFORT });
  const defaultTimeout = num(timeoutMs, num(appCfg.timeout_ms, DEFAULT_ENRICH_TIMEOUT_MS));

  return {
    baseUrl: base,
    model: resolvedModel,
    async chat({ messages, temperature = 0.2, maxTokens = 4096, reasoningEffort: callEffort = null, signal = null, timeoutMs: reqTimeout = null } = {}) {
      const headers = { 'content-type': 'application/json' };
      if (key) headers.authorization = `Bearer ${key}`;
      const effectiveEffort = resolveEffectiveReasoningEffort(globalEffort, callEffort ?? reasoningEffort);
      const wireEffort = toWireReasoningEffort(effectiveEffort);
      const payload = {
        model: resolvedModel, messages, temperature, max_tokens: num(maxTokens, 4096), stream: false,
      };
      if (wireEffort !== undefined && !stripCache.shouldStrip(base, resolvedModel, wireEffort)) {
        payload.reasoning_effort = wireEffort;
      }

      const budget = createDeadlineBudget(reqTimeout ?? defaultTimeout, signal);
      try {
        let response = await safeLlmFetch(endpoint(base, 'chat/completions'), {
          method: 'POST', headers, body: JSON.stringify(payload), signal: budget.signal,
        }, { fetchImpl, lookupImpl, timeoutMs: budget.remainingMs() });

        let errDetail = '';
        if (response && response.status === 400 && payload.reasoning_effort !== undefined && !budget.signal.aborted && budget.remainingMs() > 150) {
          if (typeof response.text === 'function') {
            try { errDetail = await response.text(); } catch { /* ignore */ }
          }
          if (isEffortHttp400Error(400, errDetail)) {
            stripCache.markStripped(base, resolvedModel, wireEffort);
            const { reasoning_effort: _ignored, ...retryPayload } = payload;
            response = await safeLlmFetch(endpoint(base, 'chat/completions'), {
              method: 'POST', headers, body: JSON.stringify(retryPayload), signal: budget.signal,
            }, { fetchImpl, lookupImpl, timeoutMs: budget.remainingMs() });
            errDetail = '';
          }
        }
        if (!response || response.ok === false) {
          if (!errDetail && response && typeof response.text === 'function') {
            try { errDetail = await response.text(); } catch { /* ignore */ }
          }
          const cleanDetail = redactSecrets(errDetail).slice(0, 160);
          throw fail(502, 'LLM_HTTP_ERROR', `LLM HTTP ${response ? response.status : 'нет ответа'}${cleanDetail ? `: ${cleanDetail}` : ''}`);
        }
        const data = await response.json();
        const msg = data?.choices?.[0]?.message;
        const content = str(msg?.content) || str(msg?.reasoning_content);
        if (!content) throw fail(502, 'LLM_EMPTY_RESPONSE', 'Пустой ответ LLM');
        return { content, model: str(data.model, resolvedModel), raw: data, reasoning_effort: effectiveEffort };
      } finally {
        budget.cleanup();
      }
    },
  };
}

export async function testLlmConnection({ db, dataDir, fetchImpl, lookupImpl } = {}) {
  const config = getLlmConfig(db, dataDir);
  const token = readLlmToken(dataDir);
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  const response = await safeLlmFetch(endpoint(config.base_url, 'models'), {
    method: 'GET', headers,
  }, { fetchImpl, lookupImpl, timeoutMs: 10000 });
  if (!response || response.ok === false) {
    throw fail(502, 'LLM_HTTP_ERROR', `LLM HTTP ${response ? response.status : 'нет ответа'}`);
  }
  return { ok: true, status: response.status, has_token: config.has_token };
}

export function buildEnrichMessages(thread, posts, passport) {
  const transcript = posts.map((post) => (
    `${post.author_name || post.user_id || 'unknown'}: ${str(post.message).slice(0, 600)}`
  )).join('\n').slice(0, 12000);
  const system = 'Ты аналитик корпоративных обсуждений. Отвечай кратко на русском языке СТРОГО одним JSON-объектом без длинных рассуждений. '
    + 'Ключи: title, gist, pain_points, tags, points, status, owner, next_step, decisions, next_steps. '
    + `status должен быть одним из: ${PASSPORT_STATUSES.join(', ')}.`;
  const user = `Канал: ${thread.channel_id}\nТекущий заголовок: ${passport.title || '(нет)'}\n`
    + `Переписка:\n${transcript}`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

export function parseSuggestion(text) {
  const raw = str(text).replace(/```json/gi, '```').split('```').join('').trim();
  const from = raw.indexOf('{');
  const to = raw.lastIndexOf('}');
  if (from >= 0 && to > from) {
    try {
      const obj = JSON.parse(raw.slice(from, to + 1));
      return {
        title: str(obj.title).slice(0, 120),
        gist: str(obj.gist),
        pain_points: toStringArray(obj.pain_points),
        tags: toStringArray(obj.tags),
        points: obj.points,
        status: str(obj.status),
        owner: str(obj.owner),
        next_step: str(obj.next_step),
        decisions: toStringArray(obj.decisions),
        next_steps: toStringArray(obj.next_steps),
      };
    } catch {
      // Текстовый fallback ниже.
    }
  }
  const firstLine = raw.split(/\r?\n/).find((line) => line.trim()) || '';
  return {
    title: preview(firstLine, 80), gist: preview(raw, 500), pain_points: [], tags: [],
    points: [], status: 'triaged', owner: '', next_step: '', decisions: [], next_steps: [],
  };
}

export async function enrichThread(db, threadId, { client, now = Date.now(), maxPosts = 60, force = false } = {}) {
  const id = str(threadId);
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(id);
  if (!thread) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${id} не найден`);
  if (!client || typeof client.chat !== 'function') {
    throw fail(400, 'LLM_CLIENT_REQUIRED', 'Нужен LLM-клиент');
  }
  const passport = ensurePassport(db, id, { now });
  const since = num(passport.last_enriched_post_seq);
  const limit = num(maxPosts, 60);
  const authorExpr = `COALESCE(NULLIF(TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), ''), NULLIF(TRIM(u.display_name), ''), u.username, p.user_id)`;
  const postsSql = hasUsersTable(db)
    ? `SELECT p.*, ${authorExpr} AS author_name FROM posts p LEFT JOIN users u ON u.id = p.user_id WHERE p.thread_id = ? AND p.seq > ? ORDER BY p.seq, p.create_at LIMIT ?`
    : 'SELECT * FROM posts WHERE thread_id = ? AND seq > ? ORDER BY seq, create_at LIMIT ?';
  let posts = db.prepare(postsSql).all(id, since, limit);
  if (!posts.length && force) {
    const latestSql = hasUsersTable(db)
      ? `SELECT p.*, ${authorExpr} AS author_name FROM posts p LEFT JOIN users u ON u.id = p.user_id WHERE p.thread_id = ? ORDER BY p.seq DESC, p.create_at DESC LIMIT ?`
      : 'SELECT * FROM posts WHERE thread_id = ? ORDER BY seq DESC, create_at DESC LIMIT ?';
    posts = db.prepare(latestSql).all(id, limit).reverse();
  }
  if (!posts.length) return { thread_id: id, passport: getPassport(db, id), skipped: true };

  const reply = await client.chat({ messages: buildEnrichMessages(thread, posts, passport) });
  const applied = applyLlmSuggestion(db, id, parseSuggestion(reply.content), {
    now, model: reply.model,
  });
  const lastSeq = Math.max(...posts.map((post) => num(post.seq)));
  const updated = setLastEnrichedPostSeq(db, id, lastSeq, { now });
  return {
    thread_id: id,
    passport: updated || applied.passport,
    suggested_title: applied.suggested_title,
    title_applied: applied.title_applied,
    title_protected: applied.title_protected,
    llm_model: reply.model,
    last_enriched_post_seq: lastSeq,
  };
}
