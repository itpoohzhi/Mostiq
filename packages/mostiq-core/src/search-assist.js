import { str, num } from './util.js';

function parseAssist(content) {
  const text = str(content).replace(/```json/gi, '```').split('```').join('').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return {
      expanded_query: str(value.expanded_query),
      explanation: str(value.explanation || value.relevance_explanation),
      ranked_ids: Array.isArray(value.ranked_ids) ? value.ranked_ids.map(String) : [],
    };
  } catch {
    return {};
  }
}

export async function assistSearch({
  query, results = [], client, timeoutMs = 1500,
} = {}) {
  if (!client || typeof client.chat !== 'function') {
    return { results, llm_status: 'disabled' };
  }
  const prompt = [
    'Проанализируй результаты локального поиска.',
    'Верни JSON: {"expanded_query":"","ranked_ids":[],"explanation":""}.',
    `Запрос: ${str(query)}`,
    `Результаты: ${JSON.stringify(results).slice(0, 12000)}`,
  ].join('\n');

  try {
    const timeout = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('search assist timeout')), timeoutMs);
    });
    const reply = await Promise.race([client.chat({
      messages: [{ role: 'system', content: 'Ты ассистент поиска.' }, { role: 'user', content: prompt }],
      temperature: 0,
      maxTokens: 300,
    }), timeout]);
    const assist = parseAssist(reply.content);
    let ordered = results;
    if (assist.ranked_ids.length) {
      const byId = new Map(results.map((item) => [String(item.id), item]));
      const ranked = assist.ranked_ids.map((id) => byId.get(id)).filter(Boolean);
      ordered = [...ranked, ...results.filter((item) => !assist.ranked_ids.includes(String(item.id)))];
    }
    return { results: ordered, llm_status: 'ok', ...assist };
  } catch {
    return { results, llm_status: 'fallback' };
  }
}

export function searchLocal(db, query, { limit = 20 } = {}) {
  const text = str(query).trim();
  if (!text) return [];
  try {
    return db.prepare(`SELECT rowid AS id, * FROM threads_fts
      WHERE threads_fts MATCH ? ORDER BY bm25(threads_fts) LIMIT ?`).all(text, num(limit, 20));
  } catch {
    try {
      const like = `%${text}%`;
      return db.prepare(`SELECT * FROM threads
        WHERE COALESCE(title,'') LIKE ? OR COALESCE(channel_id,'') LIKE ?
        ORDER BY create_at DESC LIMIT ?`).all(like, like, num(limit, 20));
    } catch {
      return [];
    }
  }
}

export async function searchWithAssist({
  db, query, client, enabled = true, limit = 20, timeoutMs = 1500,
} = {}) {
  const results = searchLocal(db, query, { limit });
  if (!enabled) return { results, llm_status: 'disabled' };
  return assistSearch({ query, results, client, timeoutMs });
}
