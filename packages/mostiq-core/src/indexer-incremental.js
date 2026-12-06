// Обход каналов: backfill (before-цепочка до горизонта) и incremental (since=incremental_since − 60 с) для complete-каналов.
// Курсор пишется в той же транзакции, что и последний батч страницы; при ошибке курсорные поля не затираются.
import { parseOrderedPosts, hashWorkerPage } from './indexer-worker.js';
import {
  chunkPosts, deletedPostIds, incrementalSince, nextIncrementalAt, retryDelayMs,
} from './indexer-plan.js';
import { num } from './util.js';

const tsOf = (p) => Math.max(num(p.create_at), num(p.update_at));

// Разбор страницы MM: нормализованные посты (порядок/хеш), «сырые» живые посты для upsert и удалённые id.
export function readPage(payload, channelId, limit) {
  const parsed = parseOrderedPosts(payload, channelId, limit);
  const map = payload?.posts && typeof payload.posts === 'object' ? payload.posts : {};
  const live = parsed.posts.filter((p) => !(num(map[p.id]?.delete_at) > 0));
  return {
    parsed, count: parsed.posts.length, hash: hashWorkerPage(parsed.posts), deletedIds: deletedPostIds(payload),
    raws: live.map((p) => ({ ...map[p.id], channel_id: p.channel_id })), maxTs: parsed.posts.reduce((m, p) => Math.max(m, tsOf(p)), 0),
  };
}

// Батчи ≤60 постов в отдельных транзакциях; курсор и удаления — с последним батчем (идемпотентно при повторе).
export async function commitPage(ctx, channelId, page, cursor, raws = page.raws) {
  const chunks = chunkPosts(raws, ctx.config.batchPosts);
  let inserted = 0;
  for (let i = 0; i < chunks.length; i += 1) {
    const last = i === chunks.length - 1;
    const res = await ctx.store.applyPage({
      channel_id: channelId, posts: chunks[i], deleted_ids: last ? page.deletedIds : [], cursor: last ? cursor : null, now: ctx.now(),
    });
    inserted += num(res?.inserted);
    ctx.stats.posts += num(res?.inserted) + num(res?.updated);
    ctx.afterBatch?.();
    if (!last) await ctx.sleep(ctx.config.batchYieldMs);
  }
  ctx.stats.pages += 1;
  if (inserted > 0) ctx.report({ type: 'posts-changed', channel_id: channelId, inserted, newest_create_at: page.parsed.newestCreateAt });
  return inserted;
}

export async function backfillVisit(ctx, channel) {
  const { config } = ctx;
  const id = channel.channel_id;
  let cur = { ...channel };
  const result = { pages: 0, inserted: 0, state: 'backfill' };
  for (let i = 0; i < config.pagesPerVisit && !ctx.shouldStop(); i += 1) {
    const before = cur.next_before || '';
    const payload = await ctx.client.getJson(`/api/v4/channels/${id}/posts?per_page=${config.pageSize}${before ? `&before=${before}` : ''}`);
    const page = readPage(payload, id, config.pageSize);
    const now = ctx.now();
    result.pages += 1;
    if (before && page.count > 0 && (page.parsed.nextBefore === before || page.hash === cur.last_page_hash)) {
      const n = num(cur.retry_count) + 1;
      await ctx.store.patchCursor(id, {
        phase: 'degraded', last_error_code: 'REPEATED_PAGE_HASH', last_error_at: now, retry_count: n,
        consecutive_failures: num(cur.consecutive_failures) + 1, next_retry_at: now + retryDelayMs({ permanent: false }, n - 1), last_page_hash: page.hash,
      });
      ctx.stats.errors += 1;
      return { ...result, state: 'degraded' };
    }
    const horizonAt = now - config.horizonMs;
    const done = page.count === 0 || (page.parsed.oldestCreateAt > 0 && page.parsed.oldestCreateAt < horizonAt);
    const cursor = {
      phase: done ? 'complete' : 'backfill', next_before: done ? '' : page.parsed.nextBefore,
      newest_before: cur.newest_before || page.parsed.latestPostId, newest_post_id: cur.newest_post_id || page.parsed.latestPostId,
      newest_create_at: page.parsed.newestCreateAt, oldest_create_at: page.parsed.oldestCreateAt || num(cur.oldest_create_at),
      last_page_hash: page.hash, stagnant_runs: 0, pages_in_run: num(cur.pages_in_run) + 1, retry_count: 0, consecutive_failures: 0,
      last_error_code: '', last_error_at: null, next_retry_at: 0, incremental_since: page.maxTs,
      ...(done ? { incremental_next_at: now } : {}),
    };
    result.inserted += await commitPage(ctx, id, page, cursor, page.raws.filter((p) => num(p.create_at) >= horizonAt));
    cur = { ...cur, ...cursor };
    if (done) return { ...result, state: 'complete' };
    await ctx.sleep(config.pacingMs);
  }
  return result;
}

// since-запрос; если ответ полный (≥ pageSize) и якорь сдвинулся — повторяем с новым since (без overlap), максимум 10 раз.
export async function incrementalVisit(ctx, channel) {
  const { config } = ctx;
  const id = channel.channel_id;
  let since = incrementalSince(channel, ctx.now());
  let anchor = num(channel.incremental_since);
  const result = { pages: 0, inserted: 0 };
  for (let guard = 0; guard < 10; guard += 1) {
    const payload = await ctx.client.getJson(`/api/v4/channels/${id}/posts?since=${since}&per_page=${config.pageSize}`);
    const page = readPage(payload, id, Number.MAX_SAFE_INTEGER);
    result.pages += 1;
    anchor = Math.max(anchor, page.maxTs);
    const final = page.count < config.pageSize || page.maxTs <= since;
    const now = ctx.now();
    const cursor = { incremental_since: anchor, newest_create_at: page.parsed.newestCreateAt };
    if (final) Object.assign(cursor, { incremental_next_at: nextIncrementalAt({ ...channel, incremental_since: anchor }, now), last_error_code: '', last_error_at: null, retry_count: 0 });
    result.inserted += await commitPage(ctx, id, page, cursor);
    if (final) break;
    since = page.maxTs;
  }
  return result;
}

// Патч курсора при ошибке: меняются только фаза/код/время/ретраи — next_before, hash и прочие поля прогресса сохраняются.
export function errorPatch(kind, channel, cls, now) {
  const n = num(channel.retry_count) + 1;
  const retryAt = now + retryDelayMs(cls, num(channel.retry_count));
  const base = { last_error_code: cls.code, last_error_at: now, retry_count: n, consecutive_failures: num(channel.consecutive_failures) + 1 };
  return kind === 'incremental' ? { ...base, incremental_next_at: retryAt } : { ...base, phase: 'degraded', next_retry_at: retryAt };
}
