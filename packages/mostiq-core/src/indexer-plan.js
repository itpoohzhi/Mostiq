// План индексатора (чистые функции, без I/O): константы, очереди backfill/incremental, backoff, классификация ошибок.
export const HORIZON_DAYS = 183;
export const HORIZON_MS = HORIZON_DAYS * 24 * 3600 * 1000;
export const PAGE_SIZE = 200;
export const PAGES_PER_VISIT = 3;
export const PAGE_PACING_MS = 150;
export const BATCH_POSTS = 60;
export const BATCH_YIELD_MS = 10;
export const REQ_TIMEOUT_MS = 20_000;
export const INCREMENTAL_ACTIVE_MS = 30_000;
export const INCREMENTAL_IDLE_MS = 300_000;
export const INCREMENTAL_OVERLAP_MS = 60_000;
export const DISCOVERY_MS = 600_000;
export const USERS_BATCH = 100;
export const USER_MISS_TTL_MS = 6 * 3600 * 1000;
export const BACKOFF_MS = Object.freeze([5 * 60_000, 15 * 60_000, 3600_000, 6 * 3600_000]);
export const FORBIDDEN_BACKOFF_MS = 6 * 3600_000;
export const HEAP_SOFT_BYTES = 160 * 1024 * 1024;
export const RSS_SOFT_BYTES = 768 * 1024 * 1024;
export const MAX_RECYCLES_PER_HOUR = 6;
export const RECYCLE_RESTART_MS = 5000;
export const ACTIVE_WINDOW_MS = 24 * 3600 * 1000;
export const RETRYABLE_CODES = Object.freeze([
  'REPEATED_PAGE_HASH', 'MM_API_ERROR', '23', 'TimeoutError', 'AbortError', 'MM_TIMEOUT',
  'MM_NETWORK', 'MM_RATE_LIMITED', 'STAGNANT_BEFORE', 'NO_PROGRESS', 'RSS_BUDGET_EXCEEDED', '',
]);

export const backoffMs = (retryCount) => BACKOFF_MS[Math.min(Math.max(0, Number(retryCount) || 0), BACKOFF_MS.length - 1)];

// Классификация ошибок MM → код курсора (spec §3.5). Для 429 учитывается Retry-After (мс).
export function classifyError(err) {
  const status = Number(err?.httpStatus ?? err?.status ?? 0);
  const raw = String(err?.code ?? err?.name ?? '');
  const msg = String(err?.message ?? '');
  const out = { code: 'MM_API_ERROR', fatalAuth: false, retryAfterMs: 0, permanent: false };
  if (status === 401 || raw === 'MM_SESSION_REQUIRED') return { ...out, code: 'MM_AUTH', fatalAuth: true };
  if (status === 429) return { ...out, code: 'MM_RATE_LIMITED', retryAfterMs: Math.max(0, Number(err?.retryAfterMs) || 0) };
  if (status === 403) return { ...out, code: 'MM_FORBIDDEN', permanent: true };
  if (status === 404) return { ...out, code: 'MM_NOT_FOUND', permanent: true };
  if (status >= 500) return { ...out, code: 'MM_API_ERROR' };
  if (raw === 'TimeoutError' || raw === 'AbortError' || raw === '23' || raw === 'MM_TIMEOUT') return { ...out, code: 'MM_TIMEOUT' };
  if (/ECONNRESET|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|fetch failed/i.test(`${raw} ${msg} ${err?.cause?.code ?? ''}`)) return { ...out, code: 'MM_NETWORK' };
  if (raw === 'MM_ALLOWLIST_DENIED' || raw === 'MM_WRITE_FORBIDDEN') return { ...out, code: raw, permanent: true };
  return { ...out, code: raw && raw !== 'Error' ? raw : 'MM_API_ERROR' };
}

// Задержка до следующей попытки канала после ошибки.
export function retryDelayMs(cls, retryCount) {
  if (cls.permanent) return FORBIDDEN_BACKOFF_MS;
  return Math.max(backoffMs(retryCount), cls.retryAfterMs || 0);
}

const cursorActivity = (c) => Number(c.incremental_since) || Number(c.newest_create_at) || 0;

// Backfill-очередь: idle/backfill + degraded с истёкшим next_retry_at. Round-robin по visited, затем «активнее — раньше».
export function backfillQueue(rows, { now = Date.now(), visited = new Map() } = {}) {
  return rows.filter((c) => {
    const phase = c.phase || 'idle';
    if (phase === 'idle' || phase === 'backfill') return Number(c.next_retry_at || 0) <= now;
    return phase === 'degraded' && Number(c.next_retry_at || 0) <= now;
  }).sort((a, b) => (visited.get(a.channel_id) || 0) - (visited.get(b.channel_id) || 0)
    || cursorActivity(b) - cursorActivity(a) || String(a.channel_id).localeCompare(String(b.channel_id)));
}

// Incremental-очередь: только complete. `wakeAt` делает каналы due, если их не обходили после wake.
export function incrementalQueue(rows, { now = Date.now(), wakeAt = 0, doneAt = new Map() } = {}) {
  return rows.filter((c) => c.phase === 'complete'
    && (Number(c.incremental_next_at || 0) <= now || (wakeAt > 0 && wakeAt > (doneAt.get(c.channel_id) || 0))))
    .sort((a, b) => cursorActivity(b) - cursorActivity(a) || String(a.channel_id).localeCompare(String(b.channel_id)));
}

export const isActiveChannel = (c, now = Date.now()) => cursorActivity(c) > 0 && now - cursorActivity(c) <= ACTIVE_WINDOW_MS;
export const nextIncrementalAt = (c, now = Date.now()) => now + (isActiveChannel(c, now) ? INCREMENTAL_ACTIVE_MS : INCREMENTAL_IDLE_MS);

// since = incremental_since − 60 c; без якоря — начало горизонта (дёшево: старые каналы возвращают пусто).
export const incrementalSince = (c, now = Date.now()) => Math.max(0, (cursorActivity(c) || now - HORIZON_MS) - INCREMENTAL_OVERLAP_MS);

// Мягкий recycle: кучи Worker-а (v8 heap) ≥ 160 МиБ. Повторные recycle в час ограничены — дальше только pacing×2.
export function recycleDecision({ heapUsed = 0, heapSoft = HEAP_SOFT_BYTES, recyclesLastHour = 0, noRecycle = false } = {}) {
  if (noRecycle || heapUsed < heapSoft) return { recycle: false, pacingMult: recyclesLastHour >= MAX_RECYCLES_PER_HOUR ? 2 : 1 };
  return { recycle: recyclesLastHour < MAX_RECYCLES_PER_HOUR, pacingMult: recyclesLastHour >= MAX_RECYCLES_PER_HOUR ? 2 : 1 };
}

export const chunkPosts = (posts, size = BATCH_POSTS) => {
  const out = [];
  for (let i = 0; i < posts.length; i += size) out.push(posts.slice(i, i + size));
  return out.length ? out : [[]];
};

export function deletedPostIds(payload) {
  const map = payload?.posts && typeof payload.posts === 'object' ? payload.posts : {};
  return Object.values(map).filter((p) => p && Number(p.delete_at) > 0 && p.id).map((p) => String(p.id));
}

export function defaultConfig(overrides = {}) {
  return {
    pageSize: PAGE_SIZE, pagesPerVisit: PAGES_PER_VISIT, pacingMs: PAGE_PACING_MS, horizonMs: HORIZON_MS,
    batchPosts: BATCH_POSTS, batchYieldMs: BATCH_YIELD_MS, reqTimeoutMs: REQ_TIMEOUT_MS,
    discoveryMs: DISCOVERY_MS, heapSoftBytes: HEAP_SOFT_BYTES, idleSleepMs: 5000, ...overrides,
  };
}
