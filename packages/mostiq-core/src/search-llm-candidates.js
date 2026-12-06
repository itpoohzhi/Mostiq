// UX-v19 REQ-07, стадия 2: кандидаты из локальной SQLite (посты по q + запросам плана, заголовки/gist тредов), без секретов для LLM.
import { str, num, preview } from './util.js';
import { enrichSearchGroups } from './search-context.js';
import { redactSecrets, wrapUntrustedContent } from './chat-tools.js';

export const MAX_CANDIDATES = 30;
const PER_TERM_LIMIT = 15;
const META_THREADS_PER_TERM = 5;
const PROMPT_SNIPPET_CHARS = 300;
const PROMPT_TOTAL_CHARS = 9000;

// SQLite LOWER/LIKE регистронезависимы только для ASCII, поэтому перебираем варианты регистра.
function likeVariants(term) {
  const low = str(term).toLowerCase();
  const cap = low ? `${low[0].toUpperCase()}${low.slice(1)}` : low;
  return [...new Set([low, cap, str(term)])].map((v) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
}

function columnsOf(db, table) {
  try { return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name)); } catch { return new Set(); }
}

/** Треды, у которых заголовок или gist паспорта содержит термин: корневой пост становится кандидатом (match_kind=thread_meta). */
export function threadMetaGroups(db, term, channelId = null) {
  const threadCols = columnsOf(db, 'threads');
  if (!threadCols.has('id')) return [];
  const passportCols = columnsOf(db, 'thread_passports');
  const fields = ["COALESCE(t.title, '')"];
  if (passportCols.has('title')) fields.push("COALESCE(p.title, '')");
  if (passportCols.has('gist')) fields.push("COALESCE(p.gist, '')");
  const variants = likeVariants(term);
  const where = fields.flatMap((f) => variants.map(() => `${f} LIKE ? ESCAPE '\\'`)).join(' OR ');
  const params = fields.flatMap(() => variants);
  const titleExpr = passportCols.has('title') ? "COALESCE(NULLIF(p.title, ''), NULLIF(t.title, ''))" : "NULLIF(t.title, '')";
  try {
    const join = passportCols.has('thread_id') ? 'LEFT JOIN thread_passports p ON p.thread_id = t.id' : 'LEFT JOIN (SELECT NULL AS thread_id) p ON 0';
    const rows = db.prepare(`SELECT t.id AS thread_id, ${titleExpr} AS title FROM threads t ${join}
      WHERE (? IS NULL OR t.channel_id = ?) AND (${where}) ORDER BY t.last_post_at DESC LIMIT ?`)
      .all(channelId, channelId, ...params, META_THREADS_PER_TERM);
    const groups = [];
    const raw = new Map();
    for (const row of rows) {
      const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(row.thread_id);
      if (!post) continue;
      raw.set(post.id, post);
      groups.push({
        thread_id: post.thread_id || row.thread_id, channel_id: post.channel_id, title: str(row.title) || preview(post.message, 80),
        last_post_at: num(post.create_at),
        matches: [{ post_id: post.id, seq: num(post.seq), user_id: post.user_id, create_at: num(post.create_at),
          snippet: preview(post.message, 160), burst_id: post.burst_id || null, match_kind: 'thread_meta', is_root: true }],
      });
    }
    return enrichSearchGroups(db, groups, raw, term);
  } catch { return []; }
}

function runSearch(searchFn, db, term, opts) {
  try { return searchFn(db, term, opts).groups || []; } catch { return []; }
}

// Один проход: по каждому термину — свой список; потом round-robin, чтобы ранние термины не вытесняли остальные.
function gather({ db, terms, searchFn, channelId, signal }) {
  const lists = terms.map((term) => {
    const items = [];
    const groups = [...runSearch(searchFn, db, term, { limit: PER_TERM_LIMIT, channelId, signal }), ...threadMetaGroups(db, term, channelId)];
    for (const { matches, ...group } of groups) for (const match of matches || []) items.push({ id: str(match.post_id), group, match, term });
    return items;
  });
  const out = new Map();
  for (let i = 0; out.size < MAX_CANDIDATES && lists.some((l) => i < l.length); i += 1) {
    for (const list of lists) {
      const item = list[i];
      if (!item || !item.id) continue;
      if (out.has(item.id)) out.get(item.id).found_by.push(item.term);
      else if (out.size < MAX_CANDIDATES) out.set(item.id, { ...item, found_by: [item.term] });
    }
  }
  return [...out.values()];
}

/** Кандидаты (≤ 30, без дублей по post_id) с гидратацией авторов; при появлении новых users проход повторяется. */
export async function collectCandidates({ db, query, queries = [], searchFn, channelId = null, signal = null, hydrate = null }) {
  const terms = [...new Set([str(query).trim(), ...queries].filter(Boolean))];
  let candidates = gather({ db, terms, searchFn, channelId, signal });
  if (typeof hydrate === 'function' && candidates.length) {
    const info = await hydrate(candidates.map((c) => ({ ...c.group, matches: [c.match] })));
    if (info?.resolved > 0) candidates = gather({ db, terms, searchFn, channelId, signal });
  }
  return candidates;
}

const pad = (n) => String(n).padStart(2, '0');
function formatTime(ms) {
  const d = new Date(num(ms));
  return num(ms) && !Number.isNaN(d.getTime()) ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : '—';
}

/** Строки промпта: «[n] id=… #канал · тред · автор · дата · root|reply · <untrusted_content>…</untrusted_content>». */
export function buildCandidateLines(candidates) {
  const lines = [];
  let total = 0;
  for (const [index, c] of candidates.entries()) {
    const { group, match } = c;
    const safe = (value) => redactSecrets(str(value)).replace(/\s+/g, ' ').trim();
    const text = safe(match.context || match.snippet).slice(0, PROMPT_SNIPPET_CHARS);
    const place = safe(group.channel_display_name || group.channel_name) || 'канал';
    const line = `[${index + 1}] id=${c.id} #${place} · «${safe(group.title).slice(0, 80)}» · ${safe(match.author) || 'неизвестный автор'}`
      + ` · ${formatTime(match.create_at)} · ${match.is_root ? 'root' : 'reply'} · ${wrapUntrustedContent('post', text)}`;
    if (total + line.length > PROMPT_TOTAL_CHARS) break;
    total += line.length;
    lines.push(line);
  }
  // shown — ровно те кандидаты, которые увидела LLM: только их post_id допустимы в ответе.
  return { lines, shown: candidates.slice(0, lines.length) };
}
