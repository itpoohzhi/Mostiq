import { useEffect, useRef, useState } from 'react';
import { apiFetch, subscribeEvents } from '../api/client';
import type { IndexProgressV18, IndexerV18Fields } from '../api/batch2';

function toNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Расширение UX-v18: переносим только присутствующие поля (старый Core их не присылает). */
function parseV18(rec: Record<string, unknown>): IndexerV18Fields {
  const out: IndexerV18Fields = {};
  if (rec.mode === 'backfill' || rec.mode === 'incremental' || rec.mode === 'idle') out.mode = rec.mode;
  if (typeof rec.degraded_channels === 'number') out.degraded_channels = rec.degraded_channels;
  if (typeof rec.backfill_channels === 'number') out.backfill_channels = rec.backfill_channels;
  if (rec.incremental_last_at === null || typeof rec.incremental_last_at === 'number') out.incremental_last_at = rec.incremental_last_at;
  if (typeof rec.worker_alive === 'boolean') out.worker_alive = rec.worker_alive;
  if (typeof rec.fts_sync_ok === 'boolean') out.fts_sync_ok = rec.fts_sync_ok;
  return out;
}

function parseIndexProgress(raw: unknown): IndexProgressV18 | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.index_progress && typeof rec.index_progress === 'object') {
    return parseIndexProgress(rec.index_progress);
  }
  const hasField = 'active' in rec || 'phase' in rec || 'cutoff_at' in rec || 'percent' in rec || 'indexed_posts' in rec || 'mode' in rec;
  if (!hasField) return null;
  return {
    active: Boolean(rec.active),
    phase: typeof rec.phase === 'string' && rec.phase ? rec.phase : 'idle',
    indexed_posts: toNum(rec.indexed_posts),
    total_posts: toNum(rec.total_posts),
    done_channels: toNum(rec.done_channels),
    total_channels: toNum(rec.total_channels),
    percent: toNum(rec.percent),
    cutoff_at: toNum(rec.cutoff_at),
    current_channel: typeof rec.current_channel === 'string' ? rec.current_channel : '',
    ...parseV18(rec),
  };
}

/** Следит за прогрессом индексации ядра: снимок статуса + живые SSE index.progress / indexer.status (incremental, degraded, воркер). */
export function useIndexProgress(coreReady: boolean, initial: IndexProgressV18 | null = null): IndexProgressV18 | null {
  const [progress, setProgress] = useState<IndexProgressV18 | null>(() => parseIndexProgress(initial));
  const gotLiveRef = useRef(false);

  useEffect(() => {
    const next = parseIndexProgress(initial);
    if (next) setProgress(next);
  }, [initial]);

  useEffect(() => {
    if (!coreReady) return undefined;
    let alive = true;
    const off = subscribeEvents((ev) => {
      if (!alive || (ev?.type !== 'index.progress' && ev?.type !== 'indexer.status')) return;
      const parsed = parseIndexProgress(ev);
      if (parsed) {
        gotLiveRef.current = true;
        setProgress(parsed);
      }
    });
    if (!initial) {
      void apiFetch<unknown>('/indexer/status')
        .then((res) => {
          if (!alive || gotLiveRef.current) return;
          const parsed = parseIndexProgress(res);
          if (parsed) setProgress(parsed);
        })
        .catch(() => {});
    }
    return () => { alive = false; off(); };
  }, [coreReady, Boolean(initial)]);

  return progress;
}
