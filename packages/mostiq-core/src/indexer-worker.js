// Чистые функции индексатора (sqlite-free, без db.js): разбор страниц MM, legacy-шаг канала и relay-store (:memory:).
// Entry Worker-а — indexer-bg-worker.js; этот модуль остаётся без SQLite-зависимостей (контракт dag-gate и indexer_domain.test).
import { createHash } from 'node:crypto';
import { assertSafeMmOrigin, mmAllowlistedGetJson } from './mm-allowlist.js';
import { normalizeMmPost } from './mm-post-upsert.js';
import { str, num, clampInt } from './util.js';

export const SIX_MONTHS_MS = 180 * 24 * 60 * 60 * 1000;
export const WORKER_DEFAULTS = Object.freeze({
  cutoffMs: SIX_MONTHS_MS, maxPagesPerCycle: 8, perPage: 60, softCapMs: 45_000,
  pacingMs: 120, overlapMs: 6 * 3600 * 1000,
});
const MIB = 1024 * 1024;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function budgetsOf(input = {}) {
  return {
    maxPagesPerCycle: clampInt(input.maxPagesPerCycle, 1, 1000, 8),
    perPage: clampInt(input.perPage, 1, 60, 60),
    softCapMs: clampInt(input.softCapMs, 1, 3600_000, 45_000),
    pacingMs: clampInt(input.pacingMs, 100, 250, 120),
    cutoffMs: clampInt(input.cutoffMs, 0, Number.MAX_SAFE_INTEGER, WORKER_DEFAULTS.cutoffMs),
    cutoffAt: clampInt(input.cutoffAt, 0, Number.MAX_SAFE_INTEGER, 0),
    overlapMs: clampInt(input.overlapMs, 0, Number.MAX_SAFE_INTEGER, WORKER_DEFAULTS.overlapMs),
  };
}

function channelIdOf(cursor) {
  return str(cursor?.channel_id || cursor?.id).trim();
}

export function scheduleWorkerChannels(channels = [], now = Date.now()) {
  return [...channels].filter((c) => c.phase !== 'degraded' || c.reset === true).sort((a, b) => {
    const aNew = a.next_before || a.newest_before ? 1 : 0;
    const bNew = b.next_before || b.newest_before ? 1 : 0;
    return aNew - bNew || num(a.updated_at) - num(b.updated_at) || channelIdOf(a).localeCompare(channelIdOf(b));
  }).map((c) => ({ ...c, phase: c.reset ? 'backfill' : str(c.phase, 'idle'), _scheduledAt: now }));
}

export function parseOrderedPosts(payload, channelId = '', perPage = 60) {
  const map = payload?.posts && typeof payload.posts === 'object' ? payload.posts : {};
  const order = Array.isArray(payload?.order) ? payload.order : Object.keys(map);
  const seen = new Set();
  const posts = order.map((id) => map[id]).filter(Boolean)
    .map((raw) => normalizeMmPost({ ...raw, channel_id: raw.channel_id || channelId }))
    .filter((p) => p && (!channelId || p.channel_id === channelId) && !seen.has(p.id) && seen.add(p.id))
    .sort((a, b) => b.create_at - a.create_at || b.id.localeCompare(a.id)).slice(0, perPage);
  const latest = posts[0] || null;
  const oldest = posts.at(-1) || null;
  return {
    posts, latestPostId: str(latest?.id), nextBefore: str(oldest?.id),
    newestCreateAt: num(latest?.create_at), oldestCreateAt: num(oldest?.create_at),
  };
}

export function hashWorkerPage(posts) {
  return createHash('sha256').update(JSON.stringify(posts.map((p) => [
    p.id, p.create_at, p.update_at, p.message, p.props_json, p.file_ids_json,
  ]))).digest('hex');
}

function detectStagnation(cursor, page, hash, newCount) {
  const sameBefore = Boolean(cursor.next_before) && cursor.next_before === page.nextBefore;
  const sameHash = Boolean(cursor.last_page_hash) && cursor.last_page_hash === hash;
  const stagnantRuns = newCount === 0 ? num(cursor.stagnant_runs) + 1 : 0;
  return {
    degraded: sameBefore || sameHash || stagnantRuns >= 3,
    stagnantRuns,
    errorCode: sameBefore ? 'STAGNANT_BEFORE' : sameHash ? 'REPEATED_PAGE_HASH'
      : stagnantRuns >= 3 ? 'NO_PROGRESS' : '',
  };
}

// Один канал за вызов. Коммит подтверждается Core до следующего GET: в RAM <=2 страницы.
export async function runWorkerChannelStep(options = {}) {
  const cursor = { ...options.cursor };
  const channelId = channelIdOf(cursor);
  const budget = budgetsOf(options.budgets);
  const startedAt = num(options.startedAt, Date.now());
  const clock = options.now || Date.now;
  const defaultCutoff = budget.cutoffMs > 0 ? Math.max(0, clock() - budget.cutoffMs) : 0;
  const cutoffAt = Math.max(0, num(options.cutoffAt, budget.cutoffAt > 0 ? budget.cutoffAt : defaultCutoff));
  if (!/^[a-z0-9]{26}$/.test(channelId)) throw new TypeError('Invalid Mattermost channel id');
  const commitPage = options.commitPage;
  if (typeof commitPage !== 'function') throw new TypeError('commitPage is required');
  let pagesFetched = num(options.pagesFetched);
  let pacing = budget.pacingMs;
  let latest = null;
  const state = {
    pages: 0, insertedPosts: 0, stopped: false, reason: '', cursor: { ...cursor },
    rssBytes: num(options.rssBytes, process.memoryUsage().rss), lastPage: null,
  };
  while (state.cursor.phase !== 'degraded' && !state.stopped) {
    if (options.stopRequested?.()) { state.stopped = true; state.reason = 'STOP_REQUESTED'; break; }
    if (pagesFetched >= budget.maxPagesPerCycle) { state.stopped = true; state.reason = 'PAGE_BUDGET'; break; }
    if (clock() - startedAt >= budget.softCapMs) { state.stopped = true; state.reason = 'SOFT_CAP'; break; }
    const first = !state.cursor.newest_before && !state.cursor.next_before;
    const path = `/api/v4/channels/${channelId}/posts?${first
      ? `page=0&per_page=${budget.perPage}` : `per_page=${budget.perPage}&before=${state.cursor.next_before || state.cursor.newest_before}`}`;
    const payload = await mmAllowlistedGetJson({
      baseUrl: options.mmUrl, token: options.token, path,
      fetchImpl: options.fetchImpl || globalThis.fetch, timeoutMs: 15_000, maxPerPage: 60,
    });
    pagesFetched += 1;
    state.pages += 1;
    const page = parseOrderedPosts(payload, channelId, budget.perPage);
    if (first) state.cursor.newest_before = page.latestPostId;
    const hash = hashWorkerPage(page.posts);
    const known = new Set(options.knownPostIds || []);
    const newCount = page.posts.filter((p) => !known.has(p.id)).length;
    const loop = detectStagnation(state.cursor, page, hash, newCount);
    const atOverlap = options.mode === 'incremental' && page.oldestCreateAt > 0
      && page.oldestCreateAt <= num(state.cursor.newest_create_at, clock()) - budget.overlapMs;
    const postsInWindow = cutoffAt > 0 ? page.posts.filter((p) => p.create_at >= cutoffAt) : page.posts;
    const atCutoff = cutoffAt > 0 && page.oldestCreateAt > 0 && page.oldestCreateAt < cutoffAt;
    const done = page.posts.length < budget.perPage || !page.nextBefore || atOverlap || atCutoff;
    const cursorPatch = {
      channel_id: channelId, phase: loop.degraded ? 'degraded' : done ? 'complete' : 'backfill',
      newest_before: state.cursor.newest_before || page.latestPostId,
      next_before: loop.degraded || done ? '' : page.nextBefore,
      newest_create_at: Math.max(num(state.cursor.newest_create_at), page.newestCreateAt),
      newest_post_id: state.cursor.newest_post_id || page.latestPostId,
      oldest_create_at: page.oldestCreateAt || num(state.cursor.oldest_create_at),
      last_page_hash: hash, stagnant_runs: loop.stagnantRuns,
      pages_in_run: num(state.cursor.pages_in_run) + 1, last_error_code: loop.errorCode,
    };
    state.rssBytes = num(options.rssBytes, process.memoryUsage().rss);
    const message = { type: 'commit_page', runId: options.runId, channelId, posts: postsInWindow, cutoffAt,
      cursorPatch, pageHash: hash, rssBytes: state.rssBytes, mode: options.mode || 'backfill' };
    const ack = await commitPage(message);
    if (ack?.ok === false) throw Object.assign(new Error(ack.code || 'PAGE_COMMIT_FAILED'), { code: ack.code });
    state.cursor = { ...state.cursor, ...cursorPatch };
    state.lastPage = { ...page, pageHash: hash };
    state.insertedPosts += num(ack?.inserted, newCount);
    latest = page.latestPostId || latest;
    const rssLimit = options.mode === 'incremental' ? 96 * MIB : 160 * MIB;
    if (state.rssBytes > rssLimit) {
      options.onRssExceeded?.({ type: 'rss_budget_exceeded', rssBytes: state.rssBytes });
      state.stopped = true; state.reason = 'RSS_BUDGET_EXCEEDED'; break;
    }
    if (state.cursor.phase === 'degraded' || state.cursor.phase === 'complete') break;
    pacing = clampInt(pacing + (state.rssBytes > rssLimit * 0.75 ? 25 : -5), 100, 250, budget.pacingMs);
    if (options.pacing !== false) await sleep(pacing);
  }
  return { ...state, latestPostId: latest };
}

export async function runWorkerCycle(message, context = {}) {
  if (message.mmUrl) assertSafeMmOrigin(message.mmUrl);
  const budget = budgetsOf(message.budgets);
  const startedAt = Date.now();
  const cutoffAt = Math.max(0, num(message.cutoffAt, budget.cutoffAt > 0 ? budget.cutoffAt
    : budget.cutoffMs > 0 ? Math.max(0, startedAt - budget.cutoffMs) : 0));
  let pagesFetched = 0;
  const results = [];
  const failedChannels = [];
  let sessionRequired = false;
  for (const channel of scheduleWorkerChannels(message.channels, startedAt)) {
    if (pagesFetched >= budget.maxPagesPerCycle || Date.now() - startedAt >= budget.softCapMs || context.stopRequested?.()) break;
    try {
      const result = await runWorkerChannelStep({
        ...message, ...context, cutoffAt, cursor: channel, startedAt, pagesFetched,
        budgets: { ...budget, maxPagesPerCycle: budget.maxPagesPerCycle },
      });
      pagesFetched += result.pages;
      results.push(result);
    } catch (err) {
      const httpStatus = num(err?.httpStatus, num(err?.status, 0));
      const code = httpStatus === 401 ? 'MM_SESSION_REQUIRED' : str(err?.code, 'MM_API_ERROR');
      if (httpStatus === 401 || code === 'MM_SESSION_REQUIRED') {
        sessionRequired = true;
        failedChannels.push({ channel_id: channel.channel_id, code: 'MM_SESSION_REQUIRED', httpStatus: 401 });
        break;
      }
      const nextRetryAt = Date.now() + 5 * 60 * 1000;
      const cursorPatch = {
        channel_id: channel.channel_id,
        phase: 'degraded',
        last_error_code: code,
        next_retry_at: nextRetryAt,
        consecutive_failures: num(channel.consecutive_failures) + 1,
      };
      let commitError = null;
      if (typeof context.commitPage === 'function') {
        try {
          await context.commitPage({
            type: 'commit_page',
            runId: message.runId,
            channelId: channel.channel_id,
            posts: [],
            cursorPatch,
            pageHash: '',
            rssBytes: process.memoryUsage().rss,
            mode: message.mode || 'backfill',
          });
        } catch (commitErr) {
          commitError = str(commitErr?.message || commitErr || 'COMMIT_PAGE_FAILED');
        }
      }
      failedChannels.push({ channel_id: channel.channel_id, code, httpStatus, ...(commitError ? { commit_error: commitError } : {}) });
      results.push({ channelId: channel.channel_id, pages: 0, cursor: cursorPatch, error: code, httpStatus, ...(commitError ? { commit_error: commitError } : {}) });
    }
  }
  return { runId: message.runId, pagesFetched, results, failed_channels: failedChannels, session_required: sessionRequired };
}

// Операции store, доступные Worker-у в relay-режиме (БД :memory: принадлежит main). Whitelist для supervisor.
export const RELAY_OPS = Object.freeze([
  'listCursors', 'ensureChannels', 'applyPage', 'patchCursor', 'resetBackoff', 'unknownUserIds', 'upsertUsers',
  'markUserMiss', 'startRun', 'touchRun', 'recordRun', 'setMeta', 'getMeta', 'meUserId',
]);

// Relay-store: те же методы, что у createDbStore, но через RPC `rpc`/`rpc-result` в main (коммит применяет main под BEGIN IMMEDIATE).
export function createRelayStore(port) {
  let seq = 0;
  const pending = new Map();
  port.on('message', (m) => {
    if (m?.type !== 'rpc-result') return;
    const entry = pending.get(m.id);
    if (!entry) return;
    pending.delete(m.id);
    if (m.ok) entry.resolve(m.result);
    else entry.reject(Object.assign(new Error(m.error?.message || 'RELAY_RPC_FAILED'), { code: m.error?.code }));
  });
  const call = (op, args) => new Promise((resolve, reject) => {
    seq += 1;
    pending.set(seq, { resolve, reject });
    port.postMessage({ type: 'rpc', id: seq, op, args });
  });
  const store = Object.fromEntries(RELAY_OPS.map((op) => [op, (...args) => call(op, args)]));
  store.ftsRepair = async () => ({ phase: 'skipped' }); // repair выполняется в direct-режиме; :memory: пересобирается inline
  return store;
}
