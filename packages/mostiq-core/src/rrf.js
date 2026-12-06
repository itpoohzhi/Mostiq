// Reciprocal Rank Fusion (RRF, k=60) для слияния FTS5 и семантических векторов (UX-v21 REQ-07).
import { enrichSearchGroups } from './search-context.js';
import { str, num, preview } from './util.js';

export const DEFAULT_RRF_K = 60;

/** Чистая функция подсчёта RRF-рангов по упорядоченным спискам thread_id. */
export function computeRrfRanks(ftsIds = [], vecIds = [], { k = DEFAULT_RRF_K } = {}) {
  const map = new Map();
  const add = (id, rank, source) => {
    const key = str(id);
    if (!key) return;
    let entry = map.get(key);
    if (!entry) {
      entry = { id: key, rrf_score: 0, matched_by: [] };
      map.set(key, entry);
    }
    entry.rrf_score += 1 / (k + rank);
    if (!entry.matched_by.includes(source)) entry.matched_by.push(source);
  };
  ftsIds.forEach((id, i) => add(id, i + 1, 'fts'));
  vecIds.forEach((id, i) => add(id, i + 1, 'vector'));
  return [...map.values()].sort((a, b) => b.rrf_score - a.rrf_score);
}

function loadVectorOnlyGroup(db, vecHit, query) {
  const tid = str(vecHit.entity_id);
  const t = db.prepare('SELECT * FROM threads WHERE id = ?').get(tid);
  if (!t) return null;
  const passport = db.prepare('SELECT title FROM thread_passports WHERE thread_id = ?').get(tid);
  const rootId = str(t.root_post_id || tid);
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(rootId)
    || db.prepare('SELECT * FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(tid);
  if (!post) return null;
  const title = str(passport?.title || t.title) || preview(post.message, 80);
  const match = {
    post_id: post.id,
    seq: num(post.seq),
    user_id: post.user_id,
    create_at: num(post.create_at),
    snippet: preview(post.message, 160),
    burst_id: post.burst_id || null,
    match_kind: 'semantic',
    is_root: post.id === post.thread_id,
    matched_by: ['vector'],
    semantic_score: vecHit.score,
  };
  return {
    group: {
      thread_id: tid,
      channel_id: str(t.channel_id || post.channel_id),
      title,
      last_post_at: Math.max(num(t.last_post_at), num(post.create_at)),
      matches: [match],
      matched_by: ['vector'],
      semantic_score: vecHit.score,
    },
    rawPost: post,
  };
}

/** Слияние FTS5-групп и top-K векторных совпадений через RRF, возврат групп и кандидатов для LLM. */
export function reciprocalRankFusion({
  ftsGroups = [], vectorHits = [], db, query = '', k = DEFAULT_RRF_K, limit = 30,
} = {}) {
  const ftsByThread = new Map();
  for (const g of ftsGroups) {
    if (g?.thread_id && !ftsByThread.has(g.thread_id)) ftsByThread.set(g.thread_id, g);
  }
  const vecByThread = new Map();
  for (const v of vectorHits) {
    if (v?.entity_id && !vecByThread.has(v.entity_id)) vecByThread.set(v.entity_id, v);
  }

  const ranked = computeRrfRanks([...ftsByThread.keys()], [...vecByThread.keys()], { k });
  const vecOnlyLoaded = [];
  const rawPostsById = new Map();

  for (const r of ranked) {
    if (!ftsByThread.has(r.id)) {
      const loaded = loadVectorOnlyGroup(db, vecByThread.get(r.id), query);
      if (loaded) {
        vecOnlyLoaded.push({ entry: r, group: loaded.group });
        rawPostsById.set(loaded.rawPost.id, loaded.rawPost);
      }
    }
  }
  if (vecOnlyLoaded.length) {
    enrichSearchGroups(db, vecOnlyLoaded.map((x) => x.group), rawPostsById, query);
  }
  const vecGroupMap = new Map(vecOnlyLoaded.map((x) => [x.entry.id, x.group]));

  const groups = [];
  const candidates = [];
  const seenPosts = new Set();

  for (const r of ranked) {
    if (groups.length >= limit) break;
    const ftsGroup = ftsByThread.get(r.id);
    const vecGroup = vecGroupMap.get(r.id);
    const base = ftsGroup || vecGroup;
    if (!base) continue;
    const vecScore = vecByThread.get(r.id)?.score ?? null;
    const matchKindPatch = r.matched_by.length > 1 ? 'hybrid' : (r.matched_by[0] === 'vector' ? 'semantic' : null);
    const taggedMatches = (base.matches || []).map((m) => ({
      ...m,
      matched_by: r.matched_by,
      rrf_score: r.rrf_score,
      ...(vecScore != null ? { semantic_score: vecScore } : {}),
      ...(matchKindPatch && !m.llm_selected ? { match_kind: matchKindPatch } : {}),
    }));
    const group = {
      ...base,
      matched_by: r.matched_by,
      rrf_score: r.rrf_score,
      ...(vecScore != null ? { semantic_score: vecScore } : {}),
      matches: taggedMatches,
      matches_count: taggedMatches.length,
    };
    groups.push(group);
    const { matches, ...groupMeta } = group;
    for (const match of matches) {
      if (!match.post_id || seenPosts.has(match.post_id)) continue;
      seenPosts.add(match.post_id);
      candidates.push({ id: str(match.post_id), group: groupMeta, match, term: query, found_by: [query] });
    }
  }

  return { groups, candidates, ftsCount: ftsByThread.size, vectorCount: vecByThread.size };
}
