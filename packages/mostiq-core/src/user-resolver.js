// Batch user-resolver: дедуп, коалесинг in-flight, чанки по 100, TTL positive/negative кэша (REQ-UXV9-04).
import { str } from './util.js';

export const DEFAULT_USER_BATCH_SIZE = 100;
export const DEFAULT_POSITIVE_TTL_MS = 1_800_000;
export const DEFAULT_NEGATIVE_TTL_MS = 300_000;
export const DEFAULT_COALESCE_MS = 20;

function isNonEmptyId(id) {
  return typeof id === 'string' && id.trim().length > 0;
}

/**
 * Создаёт батч-резолвер пользователей Mattermost (POST /api/v4/users/ids).
 * Ошибки 5xx не попадают в negative-cache.
 */
export function createUserResolver({
  postUsersByIds,
  now = () => Date.now(),
  negativeTtlMs = DEFAULT_NEGATIVE_TTL_MS,
  positiveTtlMs = DEFAULT_POSITIVE_TTL_MS,
  batchSize = DEFAULT_USER_BATCH_SIZE,
  coalesceMs = DEFAULT_COALESCE_MS,
} = {}) {
  const positive = new Map();
  const negative = new Map();
  const inflight = new Map();
  let pendingIds = new Set();
  let pendingResolvers = [];
  let flushTimer = null;

  function getCached(id, ts) {
    const pos = positive.get(id);
    if (pos) {
      if (ts - pos.ts < positiveTtlMs) return { hit: true, user: pos.user };
      positive.delete(id);
    }
    const neg = negative.get(id);
    if (neg !== undefined) {
      if (ts - neg < negativeTtlMs) return { hit: true, user: null };
      negative.delete(id);
    }
    return { hit: false, user: null };
  }

  async function executeBatch(ids) {
    const result = new Map();
    if (!ids.length || typeof postUsersByIds !== 'function') return result;
    const chunkLimit = Math.max(1, Math.floor(batchSize));
    for (let i = 0; i < ids.length; i += chunkLimit) {
      const chunk = ids.slice(i, i + chunkLimit);
      let users = [];
      try {
        const resp = await postUsersByIds(chunk);
        users = Array.isArray(resp) ? resp : [];
      } catch (err) {
        const status = Number(err?.status ?? err?.statusCode ?? 0);
        // Ошибки 5xx/сетевые не кешируем в negative-cache, чтобы ретрай мог восстановить имена.
        if (status >= 500 || status === 0) continue;
        // 4xx на батч: не пишем в negative-cache чужие id, просто оставляем незарезолвленными.
        continue;
      }
      const ts = now();
      const returnedIds = new Set();
      for (const u of users) {
        const uid = str(u?.id).trim();
        if (!uid) continue;
        returnedIds.add(uid);
        negative.delete(uid);
        positive.set(uid, { user: u, ts });
        result.set(uid, u);
      }
      for (const uid of chunk) {
        if (!returnedIds.has(uid)) {
          negative.set(uid, ts);
        }
      }
    }
    return result;
  }

  function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(async () => {
      flushTimer = null;
      const batch = [...pendingIds];
      const resolvers = pendingResolvers;
      pendingIds = new Set();
      pendingResolvers = [];
      if (!batch.length) {
        for (const r of resolvers) r.resolve();
        return;
      }
      const p = executeBatch(batch);
      for (const uid of batch) inflight.set(uid, p);
      try {
        await p;
      } finally {
        for (const uid of batch) {
          if (inflight.get(uid) === p) inflight.delete(uid);
        }
        for (const r of resolvers) r.resolve();
      }
    }, Math.max(0, coalesceMs));
    if (typeof flushTimer.unref === 'function') flushTimer.unref();
  }

  async function resolveMany(rawIds) {
    const unique = [];
    const seen = new Set();
    for (const raw of Array.isArray(rawIds) ? rawIds : []) {
      const id = isNonEmptyId(raw) ? raw.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(id);
    }

    const out = new Map();
    const ts = now();
    const toWaitInflight = [];
    let needFlush = false;

    for (const id of unique) {
      const cached = getCached(id, ts);
      if (cached.hit) {
        if (cached.user) out.set(id, cached.user);
        continue;
      }
      if (inflight.has(id)) {
        toWaitInflight.push(inflight.get(id));
        continue;
      }
      pendingIds.add(id);
      needFlush = true;
    }

    const waitPromises = [...toWaitInflight];
    if (needFlush) {
      waitPromises.push(new Promise((resolve) => {
        pendingResolvers.push({ resolve });
        scheduleFlush();
      }));
    }
    if (waitPromises.length > 0) {
      await Promise.all(waitPromises);
    }

    const afterTs = now();
    for (const id of unique) {
      if (out.has(id)) continue;
      const cached = getCached(id, afterTs);
      if (cached.hit && cached.user) out.set(id, cached.user);
    }
    return out;
  }

  function prime(users) {
    const ts = now();
    for (const u of Array.isArray(users) ? users : []) {
      const uid = str(u?.id).trim();
      if (!uid) continue;
      negative.delete(uid);
      positive.set(uid, { user: u, ts });
    }
  }

  return { resolveMany, prime };
}
