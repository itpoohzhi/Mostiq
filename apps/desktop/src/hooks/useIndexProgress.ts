import { useEffect, useRef, useState } from 'react';
import { apiFetch, subscribeEvents } from '../api/client';
import type { IndexProgress } from '../api/realtimeTypes';

function toNum(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function parseIndexProgress(raw: unknown): IndexProgress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.index_progress && typeof rec.index_progress === 'object') {
    return parseIndexProgress(rec.index_progress);
  }
  const hasField = 'active' in rec || 'phase' in rec || 'cutoff_at' in rec || 'percent' in rec || 'indexed_posts' in rec;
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
  };
}

/** Следит за прогрессом 6-месячной индексации ядра: снимок статуса + живые SSE index.progress. */
export function useIndexProgress(coreReady: boolean, initial: IndexProgress | null = null): IndexProgress | null {
  const [progress, setProgress] = useState<IndexProgress | null>(() => parseIndexProgress(initial));
  const gotLiveRef = useRef(false);

  useEffect(() => {
    const next = parseIndexProgress(initial);
    if (next) setProgress(next);
  }, [initial]);

  useEffect(() => {
    if (!coreReady) return undefined;
    let alive = true;
    const off = subscribeEvents((ev) => {
      if (!alive || ev?.type !== 'index.progress') return;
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
