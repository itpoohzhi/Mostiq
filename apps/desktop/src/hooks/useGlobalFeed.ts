import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeEvents } from '../api/client';
import {
  fetchGlobalFeed,
  GLOBAL_FEED_FILTERS_KEY,
  normalizeFeedIds,
  type FeedCursor,
  type GlobalFeedFilters,
  type GlobalFeedPost,
} from '../api/feed';
import type { CoreEvent } from '../api/types';

type FeedCoreEvent = CoreEvent & { user_id?: string };
type RefreshMode = 'prepend' | 'replace';
type RequestMode = 'append' | RefreshMode;

const FEED_SSE_EVENTS = new Set([
  'posts.created',
  'thread_updated',
  'threads.updated',
  'reaction.updated',
  'mute.created',
  'mute.undone',
  'mm.synced',
  'core.ready',
]);

function mergeMode(current: RefreshMode | null, next: RefreshMode): RefreshMode {
  return current === 'replace' || next === 'replace' ? 'replace' : 'prepend';
}

function mergePrepend(previous: GlobalFeedPost[], fresh: GlobalFeedPost[]): GlobalFeedPost[] {
  const byId = new Map<string, GlobalFeedPost>();
  for (const post of previous) byId.set(post.id, post);
  for (const post of fresh) byId.set(post.id, post);
  return [...byId.values()].sort((a, b) => b.ts - a.ts || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0));
}

function readStoredFilters(): GlobalFeedFilters {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') {
      return { channel_ids: [], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] };
    }
    const raw = window.localStorage.getItem(GLOBAL_FEED_FILTERS_KEY);
    if (!raw) return { channel_ids: [], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] };
    const parsed = JSON.parse(raw) as Partial<GlobalFeedFilters> | null;
    const excludeChannels = normalizeFeedIds(parsed?.exclude_channel_ids), excludeUsers = normalizeFeedIds(parsed?.exclude_user_ids);
    return {
      channel_ids: normalizeFeedIds(parsed?.channel_ids).filter((id) => !excludeChannels.includes(id)),
      user_ids: normalizeFeedIds(parsed?.user_ids).filter((id) => !excludeUsers.includes(id)),
      exclude_channel_ids: excludeChannels, exclude_user_ids: excludeUsers,
    };
  } catch {
    return { channel_ids: [], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] };
  }
}

export function useGlobalFeed(teamId?: string | null) {
  const [filters, setFilters] = useState<GlobalFeedFilters>(readStoredFilters);
  const [items, setItems] = useState<GlobalFeedPost[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingNewCount, setPendingNewCount] = useState(0);
  const cursor = useRef<FeedCursor | null>(null);
  const pagesLoadedRef = useRef(0);
  const atTop = useRef(true);
  const generation = useRef(0);
  const busy = useRef(false);
  const pendingRefreshRef = useRef(false);
  const pendingModeRef = useRef<RefreshMode | null>(null);
  const pendingExplicitRefreshRef = useRef(false);
  const pendingIds = useRef(new Set<string>());
  const anonPendingSeq = useRef(0);

  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
        window.localStorage.setItem(GLOBAL_FEED_FILTERS_KEY, JSON.stringify(filters));
      }
    } catch {
      /* Игнорируем ошибку недоступного или переполненного хранилища. */
    }
  }, [filters]);

  const updateFilter = useCallback((kind: 'channel' | 'user', exclude: boolean, id: string, remove = false) => {
    const clean = normalizeFeedIds([id])[0];
    if (!clean) return;
    const key = `${exclude ? 'exclude_' : ''}${kind}_ids` as keyof GlobalFeedFilters;
    const opposite = `${exclude ? '' : 'exclude_'}${kind}_ids` as keyof GlobalFeedFilters;
    setFilters((prev) => ({ ...prev,
      [key]: remove ? prev[key].filter((v) => v !== clean) : normalizeFeedIds([...prev[key], clean]),
      [opposite]: remove ? prev[opposite] : prev[opposite].filter((v) => v !== clean),
    }));
  }, []);
  const addChannelFilter = (id: string) => updateFilter('channel', false, id);
  const removeChannelFilter = (id: string) => updateFilter('channel', false, id, true);
  const addUserFilter = (id: string) => updateFilter('user', false, id);
  const removeUserFilter = (id: string) => updateFilter('user', false, id, true);
  const addExcludeChannelFilter = (id: string) => updateFilter('channel', true, id);
  const removeExcludeChannelFilter = (id: string) => updateFilter('channel', true, id, true);
  const addExcludeUserFilter = (id: string) => updateFilter('user', true, id);
  const removeExcludeUserFilter = (id: string) => updateFilter('user', true, id, true);
  const clearFilters = useCallback(() => setFilters({ channel_ids: [], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] }), []);

  const request = useCallback(async function run(mode: RequestMode, explicit = false): Promise<void> {
    if (busy.current) {
      if (mode !== 'append') {
        pendingRefreshRef.current = true;
        pendingModeRef.current = mergeMode(pendingModeRef.current, mode);
        pendingExplicitRefreshRef.current ||= explicit;
      }
      return;
    }
    if (mode !== 'append') {
      pendingRefreshRef.current = false;
      pendingModeRef.current = null;
      pendingExplicitRefreshRef.current = false;
    }
    const pageCursor = mode === 'append' ? cursor.current : null;
    if (mode === 'append' && !pageCursor) return;
    const effectiveMode: RequestMode = mode === 'prepend' && pagesLoadedRef.current <= 1 ? 'replace' : mode;
    const capturedPendingIds = effectiveMode !== 'append' ? new Set(pendingIds.current) : null;
    busy.current = true; setLoading(true); setError(null);
    const current = generation.current;
    try {
      const page = await fetchGlobalFeed({
        channel_ids: filters.channel_ids,
        user_ids: filters.user_ids, exclude_channel_ids: filters.exclude_channel_ids, exclude_user_ids: filters.exclude_user_ids,
        team_id: teamId ?? undefined,
        ...pageCursor,
      });
      if (current !== generation.current) return;
      setItems((previous) => {
        if (effectiveMode === 'prepend') return mergePrepend(previous, page.items);
        const merged = effectiveMode === 'append' ? [...previous, ...page.items] : page.items;
        return [...new Map(merged.map((post) => [post.id, post])).values()];
      });
      if (effectiveMode !== 'prepend') {
        cursor.current = page.next_cursor;
        setHasMore(page.has_more);
        pagesLoadedRef.current = effectiveMode === 'append' ? pagesLoadedRef.current + 1 : 1;
      }
      // Удаляем только ID, захваченные до старта запроса или реально вернувшиеся в ответе,
      // чтобы не стереть SSE-события, пришедшие во время in-flight запроса при atTop=false (F-014).
      if (effectiveMode === 'prepend' || effectiveMode === 'replace') {
        if (capturedPendingIds) {
          for (const id of capturedPendingIds) pendingIds.current.delete(id);
        }
        for (const post of page.items) pendingIds.current.delete(post.id);
        setPendingNewCount(pendingIds.current.size);
      }
    } catch {
      if (current === generation.current) setError('Не удалось загрузить ленту');
    } finally {
      if (current === generation.current) {
        busy.current = false;
        setLoading(false);
        // При atTop.current === false (например, во время loadMore()) отложенный SSE-запрос НЕ дренируется:
        // pendingRefreshRef, pendingModeRef и pendingNewCount сохраняются до вызова setAtTop(true);
        // дренаж выполняется только при atTop.current === true или при явном pendingExplicitRefreshRef.current === true.
        const canDrainPending = pendingRefreshRef.current && (atTop.current || pendingExplicitRefreshRef.current);
        if (canDrainPending) {
          const nextMode = pendingModeRef.current ?? 'replace';
          const explicitRefresh = pendingExplicitRefreshRef.current;
          await run(nextMode, explicitRefresh);
        }
      }
    }
  }, [filters, teamId]);

  useEffect(() => {
    generation.current += 1; busy.current = false; cursor.current = null;
    pagesLoadedRef.current = 0;
    pendingRefreshRef.current = false; pendingModeRef.current = null; pendingExplicitRefreshRef.current = false;
    setItems([]); setHasMore(false); pendingIds.current.clear(); setPendingNewCount(0);
    void request('replace');
    return () => { generation.current += 1; };
  }, [request]);

  useEffect(() => {
    // Один кадр объединяет пачку SSE, не добавляя отдельный таймер опроса.
    let frame: number | null = null;
    let queuedMode: RefreshMode | null = null;
    const off = subscribeEvents((event) => {
      const ev = event as FeedCoreEvent;
      if (!FEED_SSE_EVENTS.has(ev.type)) return;
      const channelIds = filters.channel_ids;
      const userIds = filters.user_ids;
      const hasFilters = channelIds.length > 0 || userIds.length > 0;
      const skipCreated =
        ev.type === 'posts.created' &&
        hasFilters &&
        (channelIds.length === 0 || (Boolean(ev.channel_id) && !channelIds.includes(ev.channel_id!))) &&
        (userIds.length === 0 || (Boolean(ev.user_id) && !userIds.includes(ev.user_id!)));
      if (skipCreated || (ev.type === 'posts.created' && ((ev.channel_id && filters.exclude_channel_ids.includes(ev.channel_id)) || (ev.user_id && filters.exclude_user_ids.includes(ev.user_id))))) return;

      const eventMode: RefreshMode = ev.type === 'posts.created' ? 'prepend' : 'replace';
      if (!atTop.current) {
        pendingRefreshRef.current = true;
        pendingModeRef.current = mergeMode(pendingModeRef.current, eventMode);
        if (ev.type === 'posts.created') {
          const pendingKey = ev.post_id || `anon:${++anonPendingSeq.current}`;
          pendingIds.current.add(pendingKey);
          setPendingNewCount(pendingIds.current.size);
        }
        return;
      }
      queuedMode = mergeMode(queuedMode, eventMode);
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        const nextMode = queuedMode ?? 'replace';
        queuedMode = null;
        if (atTop.current) void request(nextMode);
        else {
          pendingRefreshRef.current = true;
          pendingModeRef.current = mergeMode(pendingModeRef.current, nextMode);
        }
      });
    });
    return () => { off(); if (frame !== null) cancelAnimationFrame(frame); };
  }, [filters, request]);

  const setAtTop = useCallback((value: boolean) => {
    atTop.current = value;
    if (value && pendingRefreshRef.current) {
      void request(pendingModeRef.current ?? 'replace');
    }
  }, [request]);

  return {
    items, hasMore, loading, error, pendingNewCount, filters,
    addChannelFilter, removeChannelFilter, addUserFilter, removeUserFilter, clearFilters,
    addExcludeChannelFilter, removeExcludeChannelFilter, addExcludeUserFilter, removeExcludeUserFilter,
    setAtTop,
    refresh: () => request('replace', true),
    loadMore: () => request('append'),
  };
}
