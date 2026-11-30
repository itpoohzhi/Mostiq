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
      explanation: str(value.explanation || value.relevance_explanation || value.answer),
      ranked_ids: Array.isArray(value.ranked_ids) ? value.ranked_ids.map(String) : [],
    };
  } catch {
    return {};
  }
}

export async function assistSearch({
  query, results = [], client, timeoutMs = 12000,
} = {}) {
  if (!client || typeof client.chat !== 'function') {
    return { results, llm_status: 'disabled' };
  }
  const compact = results.slice(0, 12).map((g) => ({
    id: g.thread_id || g.id,
    title: g.title,
    snippets: Array.isArray(g.matches) ? g.matches.slice(0, 2).map((m) => m.snippet) : [],
  }));
  const prompt = [
    'Проанализируй результаты локального поиска по корпоративным чатам.',
    'Верни строго JSON: {"expanded_query":"альтернативный короткий запрос при необходимости","ranked_ids":["thread_id_1","..."],"explanation":"краткий ответ пользователю по найденным тредам"}.',
    `Запрос: ${str(query)}`,
    `Результаты: ${JSON.stringify(compact).slice(0, 12000)}`,
  ].join('\n');

  try {
    const timeout = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('search assist timeout')), timeoutMs);
    });
    const reply = await Promise.race([client.chat({
      messages: [{ role: 'system', content: 'Ты ассистент поиска Mostiq. Отвечай кратко и строго по найденным сообщениям в JSON.' }, { role: 'user', content: prompt }],
      temperature: 0,
      maxTokens: 350,
    }), timeout]);
    const assist = parseAssist(reply.content);
    let ordered = results;
    if (assist.ranked_ids.length) {
      const keyOf = (item) => String(item.thread_id || item.id);
      const byId = new Map(results.map((item) => [keyOf(item), item]));
      const ranked = assist.ranked_ids.map((id) => byId.get(id)).filter(Boolean);
      ordered = [...ranked, ...results.filter((item) => !assist.ranked_ids.includes(keyOf(item)))];
    }
    return { results: ordered, llm_status: 'ok', llm_answer: assist.explanation || null, ...assist };
  } catch {
    return { results, llm_status: 'fallback', llm_answer: null };
  }
}

export async function assistSearchWithExpansion({
  db, query, searchResult, client, searchFn, channelId = null, timeoutMs = 12000,
} = {}) {
  const baseGroups = Array.isArray(searchResult?.groups) ? searchResult.groups : [];
  if (!client || typeof client.chat !== 'function') {
    return { ...searchResult, llm_status: 'disabled', llm_answer: null };
  }
  let merged = [...baseGroups];
  const first = await assistSearch({ query, results: merged, client, timeoutMs });
  if (first.llm_status === 'ok' && first.expanded_query && first.expanded_query !== str(query).trim()
    && merged.length < 5 && typeof searchFn === 'function') {
    const extra = searchFn(db, first.expanded_query, { limit: 15, channelId });
    const seen = new Set(merged.map((g) => String(g.thread_id || g.id)));
    for (const g of (extra?.groups || [])) {
      if (!seen.has(String(g.thread_id || g.id))) {
        seen.add(String(g.thread_id || g.id));
        merged.push(g);
      }
    }
    if (merged.length > baseGroups.length) {
      const second = await assistSearch({ query, results: merged, client, timeoutMs });
      return {
        ...searchResult,
        total: Math.max(num(searchResult?.total), merged.length),
        groups: second.results,
        llm_status: second.llm_status,
        llm_answer: second.llm_answer || first.llm_answer || null,
        expanded_query: first.expanded_query,
      };
    }
  }
  return {
    ...searchResult,
    groups: first.results,
    llm_status: first.llm_status,
    llm_answer: first.llm_answer || null,
    expanded_query: first.expanded_query || null,
  };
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
  db, query, client, enabled = true, limit = 20, timeoutMs = 12000,
} = {}) {
  const results = searchLocal(db, query, { limit });
  if (!enabled) return { results, llm_status: 'disabled' };
  return assistSearch({ query, results, client, timeoutMs });
}
