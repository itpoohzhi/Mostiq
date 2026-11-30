import { enrichThread } from './llm.js';
import { num, str } from './util.js';

export function createAutoEnricher({
  db, getLlmClient, onEnriched, now = Date.now, logger = console,
} = {}) {
  const dirty = new Set();
  let timer = null;
  let running = false;
  let intervalMs = 60000;
  let lastTick = 0;

  function markDirty(threadId) {
    dirty.add(str(threadId));
  }

  async function runTick() {
    const currentTime = typeof now === 'function' ? now() : now;
    if (lastTick && currentTime - lastTick < intervalMs && !dirty.size) return [];
    lastTick = currentTime;

    let rows = [];
    try {
      rows = db.prepare(`SELECT t.*, COALESCE(MAX(p.seq),0) AS max_seq,
        COALESCE(tp.last_enriched_post_seq,0) AS last_enriched_post_seq
        FROM threads t
        LEFT JOIN posts p ON p.thread_id=t.id
        LEFT JOIN thread_passports tp ON tp.thread_id=t.id
        GROUP BY t.id`).all();
    } catch (error) {
      logger.error?.('auto-enrich query failed', error);
      return [];
    }

    const candidates = rows.filter((row) => {
      const active = str(row.status).toLowerCase() !== 'archived' && !row.archived_at;
      return active && (dirty.has(str(row.id))
        || num(row.max_seq) > num(row.last_enriched_post_seq));
    });
    const results = [];
    for (const row of candidates) {
      const id = str(row.id);
      try {
        const client = await getLlmClient(id);
        const result = await enrichThread(db, id, { client, now: currentTime });
        dirty.delete(id);
        results.push(result);
        await onEnriched?.(result);
      } catch (error) {
        logger.error?.(`auto-enrich failed for ${id}`, error);
      }
    }
    return results;
  }

  function start(ms = 60000) {
    stop();
    intervalMs = Math.max(100, num(ms, 60000));
    timer = setInterval(() => {
      if (running) return;
      running = true;
      runTick().finally(() => { running = false; });
    }, intervalMs);
    return timer;
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { markDirty, runTick, start, stop };
}
