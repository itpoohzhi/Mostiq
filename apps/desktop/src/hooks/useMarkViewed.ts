import { useCallback, useEffect, useRef } from 'react';
import { getBridge } from '../api/client';
import { markChannelViewedOnce, markThreadViewed, type ReadStateResponse } from '../api/readState';

/** SSE-события, после которых меняются бейджи непрочитанных (каналы/ЛС/треды). */
export const READ_STATE_EVENTS = new Set(['channels.updated', 'threads.updated', 'thread_updated', 'channel_viewed', 'posts.created']);

/** Чистые обёртки POST /view: ошибки глотаем (прочтение — best-effort, источник правды — локальный Core). */
export function useMarkViewed(onViewed?: () => void) {
  const onViewedRef = useRef(onViewed);
  onViewedRef.current = onViewed;
  const viewChannel = useCallback((channelId: string): Promise<ReadStateResponse | null> => (
    markChannelViewedOnce(channelId).then((res) => { if (res) onViewedRef.current?.(); return res; })
  ), []);
  const viewThread = useCallback((threadId: string): Promise<ReadStateResponse | null> => (
    markThreadViewed(threadId).catch(() => null).then((res) => { if (res) onViewedRef.current?.(); return res; })
  ), []);
  return { viewChannel, viewThread };
}

/** Подписка на SSE прочтения с коалесцированием: бейджи обновляются сразу, без «бумеранга» устаревшего снимка. */
export function useReadStateEvents(onChange: () => void, delayMs = 300): void {
  const cbRef = useRef(onChange);
  cbRef.current = onChange;
  useEffect(() => {
    const bridge = getBridge();
    if (typeof bridge?.onEvent !== 'function') return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = bridge.onEvent((ev) => {
      const type = (ev as { type?: string } | null)?.type;
      if (!type || !READ_STATE_EVENTS.has(type) || timer !== null) return;
      timer = setTimeout(() => { timer = null; cbRef.current(); }, delayMs);
    });
    return () => { off?.(); if (timer !== null) clearTimeout(timer); };
  }, [delayMs]);
}
