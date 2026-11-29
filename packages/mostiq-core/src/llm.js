// Локальный LLM-клиент: только loopback, защита ручных заголовков при enrich.
import { applyLlmSuggestion, ensurePassport, PASSPORT_STATUSES } from './passport.js';
import { str, num, preview, toStringArray, fail } from './util.js';

export const DEFAULT_LLM_BASE_URL = 'http://127.0.0.1:1234/v1';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function assertLoopback(baseUrl) {
  let url;
  try {
    url = new URL(str(baseUrl));
  } catch {
    throw fail(400, 'LLM_BAD_URL', `Некорректный URL LLM: ${baseUrl}`);
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw fail(400, 'LLM_BAD_PROTOCOL', 'Только http/https');
  if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) {
    throw fail(400, 'LLM_NON_LOOPBACK', `LLM разрешён только на loopback, получен ${url.hostname}`);
  }
  return url;
}

export function createLlmClient({ baseUrl, apiKey = '', model, fetchImpl, timeoutMs = 20000, env = process.env } = {}) {
  const resolved = str(baseUrl || env.MM_LLM_BASE_URL || DEFAULT_LLM_BASE_URL);
  const url = assertLoopback(resolved);
  const base = url.toString().replace(/\/+$/, '');
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw fail(500, 'LLM_NO_FETCH', 'Нет доступного fetch');
  const resolvedModel = str(model || env.MM_LLM_MODEL || 'local-model');
  return {
    baseUrl: base,
    model: resolvedModel,
    async chat({ messages, temperature = 0.2, maxTokens = 700 }) {
      assertLoopback(base);
      const headers = { 'content-type': 'application/json' };
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;
      const res = await doFetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: resolvedModel, messages, temperature, max_tokens: num(maxTokens, 700), stream: false }),
        signal: AbortSignal.timeout(num(timeoutMs, 20000)),
      });
      if (!res || res.ok === false) throw fail(502, 'LLM_HTTP_ERROR', `LLM HTTP ${res ? res.status : 'нет ответа'}`);
      const data = await res.json();
      const content = str(data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content);
      if (!content) throw fail(502, 'LLM_EMPTY_RESPONSE', 'Пустой ответ LLM');
      return { content, model: str(data.model, resolvedModel), raw: data };
    },
  };
}

export function buildEnrichMessages(thread, posts, passport) {
  const transcript = posts.map((p) => `${p.user_id || 'unknown'}: ${str(p.message).slice(0, 600)}`).join('\n').slice(0, 12000);
  const system = 'Ты аналитик корпоративных обсуждений. Отвечай СТРОГО одним JSON-объектом без пояснений. '
    + 'Ключи: title (<=80 символов, по-русски), gist (краткая суть), pain_points (массив строк), '
    + `status (одно из: ${PASSPORT_STATUSES.join(', ')}), decisions (массив), next_steps (массив).`;
  const user = `Канал: ${thread.channel_id}\nТекущий заголовок: ${passport.title || '(нет)'}\n`
    + `Заголовок заблокирован пользователем: ${passport.title_locked ? 'да' : 'нет'}\n\nПереписка:\n${transcript}`;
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
        status: str(obj.status),
        decisions: toStringArray(obj.decisions),
        next_steps: toStringArray(obj.next_steps),
      };
    } catch {
      // переходим к текстовому fallback
    }
  }
  const firstLine = raw.split(/\r?\n/).find((l) => l.trim()) || '';
  return { title: preview(firstLine, 80), gist: preview(raw, 500), pain_points: [], status: 'triaged', decisions: [], next_steps: [] };
}

export async function enrichThread(db, threadId, { client, now = Date.now(), maxPosts = 60 } = {}) {
  const id = str(threadId);
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(id);
  if (!thread) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${id} не найден`);
  if (!client || typeof client.chat !== 'function') throw fail(400, 'LLM_CLIENT_REQUIRED', 'Нужен loopback LLM-клиент');
  const passport = ensurePassport(db, id, { now });
  const posts = db.prepare('SELECT * FROM posts WHERE thread_id = ? ORDER BY create_at, seq LIMIT ?').all(id, num(maxPosts, 60));
  const reply = await client.chat({ messages: buildEnrichMessages(thread, posts, passport) });
  const suggestion = parseSuggestion(reply.content);
  const applied = applyLlmSuggestion(db, id, suggestion, { now, model: reply.model });
  return {
    thread_id: id,
    passport: applied.passport,
    suggested_title: applied.suggested_title,
    title_applied: applied.title_applied,
    title_protected: applied.title_protected,
    llm_model: reply.model,
  };
}
