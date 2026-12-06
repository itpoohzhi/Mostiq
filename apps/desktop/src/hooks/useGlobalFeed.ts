import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeEvents } from '../api/client';
import {
  fetchGlobalFeed,
  formatFeedAfter,
  GLOBAL_FEED_FILTERS_KEY,
  normalizeFeedIds,
  type FeedCursor,
  type GlobalFeedFilters,
  type GlobalFeedPost,
} from '../api/feed';
import type { CoreEvent } from '../api/types';

type FeedCoreEvent = CoreEvent & { user_id?: string };
/** replace — сброс к свежей странице; merge — обновить свежую страницу, сохранив историю; append — догон хвоста (after). */
type RefreshMode = 'replace' | 'merge' | 'append';
type RequestMode = RefreshMode | 'older';

const FEED_SSE_EVENTS = new Set([
  'posts.created', 'thread_updated', 'threads.updated', 'reaction.updated',
  'mute.created', 'mute.undone', 'mm.synced', 'core.ready',
]);
const MODE_RANK: Record<RefreshMode, number> = { append: 0, merge: 1, replace: 2 };
const MAX_CATCH_UP_PAGES = 5;
const EMPTY_FILTERS: GlobalFeedFilters = { channel_ids: [], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] };

export interface UseGlobalFeedOptions {
  meUserId?: string | null;
  /** Вызывается после живого добавления постов в конец ленты (для useStickToBottom). */
  onAppend?: (count: number, meta: { own: boolean }) => void;
}

function strongerMode(current: RefreshMode | null, next: RefreshMode): RefreshMode {
  return current === null || MODE_RANK[next] > MODE_RANK[current] ? next : current;
}

/** Лента хранится по возрастанию (ts ASC, id ASC): новые внизу, история подгружается сверху. */
function mergeAsc(...lists: GlobalFeedPost[][]): GlobalFeedPost[] {
  const byId = new Map<string, GlobalFeedPost>();
  for (const list of lists) for (const post of list) byId.set(post.id, post);
  return [...byId.values()].sort((a, b) => a.ts - b.ts || (a.id > b.id ? 1 : a.id < b.id ? -1 : 0));
}

function readStoredFilters(): GlobalFeedFilters {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') return { ...EMPTY_FILTERS };
    const raw = window.localStorage.getItem(GLOBAL_FEED_FILTERS_KEY);
    if (!raw) return { ...EMPTY_FILTERS };
    const parsed = JSON.parse(raw) as Partial<GlobalFeedFilters> | null;
    const excludeChannels = normalizeFeedIds(parsed?.exclude_channel_ids), excludeUsers = normalizeFeedIds(parsed?.exclude_user_ids);
    return {
      channel_ids: normalizeFeedIds(parsed?.channel_ids).filter((id) => !excludeChannels.includes(id)),
      user_ids: normalizeFeedIds(parsed?.user_ids).filter((id) => !excludeUsers.includes(id)),
      exclude_channel_ids: excludeChannels, exclude_user_ids: excludeUsers,
    };
  } catch {
    return { ...EMPTY_FILTERS };
  }
}

export function useGlobalFeed(teamId?: string | null, options: UseGlobalFeedOptions = {}) {
  const [filters, setFilters] = useState<GlobalFeedFilters>(readStoredFilters);
  const [items, setItems] = useState<GlobalFeedPost[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appendCount, setAppendCount] = useState(0);
  const itemsRef = useRef<GlobalFeedPost[]>([]);
  const cursor = useRef<FeedCursor | null>(null);
  const pagesLoadedRef = useRef(0);
  const generation = useRef(0);
  const busy = useRef(false);
  const pendingModeRef = useRef<RefreshMode | null>(null);
  const pendingOlderRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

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
  const clearFilters = useCallback(() => setFilters({ ...EMPTY_FILTERS }), []);

  const request = useCallback(async function run(mode: RequestMode): Promise<void> {
    if (busy.current) {
      if (mode === 'older') pendingOlderRef.current = true;
      else pendingModeRef.current = strongerMode(pendingModeRef.current, mode);
      return;
    }
    const current = generation.current;
    const silent = mode === 'append' || mode === 'merge';
    const base = {
      channel_ids: filters.channel_ids, user_ids: filters.user_ids,
      exclude_channel_ids: filters.exclude_channel_ids, exclude_user_ids: filters.exclude_user_ids,
      team_id: teamId ?? undefined, order: 'asc' as const,
    };
    const commit = (next: GlobalFeedPost[]) => { itemsRef.current = next; setItems(next); };
    const announce = (fresh: GlobalFeedPost[]) => {
      if (!fresh.length) return;
      const me = optionsRef.current.meUserId;
      const own = fresh.some((post) => post.is_me === true || Boolean(me && post.user_id === me));
      setAppendCount((value) => value + fresh.length);
      optionsRef.current.onAppend?.(fresh.length, { own });
    };
    const refetchNewest = async (reset: boolean) => {
      const page = await fetchGlobalFeed(base);
      if (current !== generation.current) return;
      const previous = itemsRef.current;
      const known = new Set(previous.map((post) => post.id));
      const lastTs = previous.at(-1)?.ts ?? 0;
      const fresh = previous.length ? page.items.filter((post) => !known.has(post.id) && post.ts >= lastTs) : [];
      const dropHistory = reset || pagesLoadedRef.current <= 1;
      commit(dropHistory ? mergeAsc(page.items) : mergeAsc(previous, page.items));
      if (dropHistory) { cursor.current = page.next_cursor; setHasMore(page.has_more); pagesLoadedRef.current = 1; }
      announce(fresh);
    };
    const catchUp = async () => {
      const last = itemsRef.current.at(-1);
      if (!last) { await refetchNewest(true); return; }
      const added: GlobalFeedPost[] = [];
      let after = formatFeedAfter(last);
      for (let i = 0; i < MAX_CATCH_UP_PAGES; i += 1) {
        const page = await fetchGlobalFeed({ ...base, after });
        if (current !== generation.current) return;
        const known = new Set([...itemsRef.current, ...added].map((post) => post.id));
        added.push(...page.items.filter((post) => !known.has(post.id)));
        if (!page.next_after) break;
        after = `${page.next_after.after_ts}:${page.next_after.after_id}`;
      }
      if (!added.length) return;
      commit(mergeAsc(itemsRef.current, added));
      announce(added);
    };
    const loadOlderPage = async () => {
      const pageCursor = cursor.current;
      if (!pageCursor) return;
      const page = await fetchGlobalFeed({ ...base, ...pageCursor });
      if (current !== generation.current) return;
      commit(mergeAsc(page.items, itemsRef.current));
      cursor.current = page.next_cursor; setHasMore(page.has_more); pagesLoadedRef.current += 1;
    };

    if (mode === 'older' && !cursor.current) return;
    busy.current = true;
    if (!silent) { setLoading(true); setError(null); }
    try {
      if (mode === 'older') await loadOlderPage();
      else if (mode === 'append') await catchUp();
      else await refetchNewest(mode === 'replace');
    } catch {
      if (current === generation.current && !silent) setError('Не удалось загрузить ленту');
    } finally {
      if (current === generation.current) {
        busy.current = false;
        if (!silent) setLoading(false);
        // Отложенные запросы выполняем по одному: сначала обновление хвоста, затем подгрузка истории.
        const next = pendingModeRef.current;
        if (next) { pendingModeRef.current = null; await run(next); }
        else if (pendingOlderRef.current) { pendingOlderRef.current = false; await run('older'); }
      }
    }
  }, [filters, teamId]);

  useEffect(() => {
    generation.current += 1; busy.current = false; cursor.current = null;
    pagesLoadedRef.current = 0; pendingModeRef.current = null; pendingOlderRef.current = false;
    itemsRef.current = []; setItems([]); setHasMore(false);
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
      const excluded = ev.type === 'posts.created' && Boolean((ev.channel_id && filters.exclude_channel_ids.includes(ev.channel_id)) || (ev.user_id && filters.exclude_user_ids.includes(ev.user_id)));
      if (skipCreated || excluded) return;
      const eventMode: RefreshMode = ev.type === 'posts.created' ? 'append'
        : ev.type === 'reaction.updated' || ev.type === 'thread_updated' || ev.type === 'threads.updated' ? 'merge' : 'replace';
      queuedMode = strongerMode(queuedMode, eventMode);
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        const nextMode = queuedMode ?? 'replace';
        queuedMode = null;
        void request(nextMode);
      });
    });
    return () => { off(); if (frame !== null) cancelAnimationFrame(frame); };
  }, [filters, request]);

  return {
    items, hasMore, hasMoreBefore: hasMore, loading, error, filters, appendCount,
    addChannelFilter, removeChannelFilter, addUserFilter, removeUserFilter, clearFilters,
    addExcludeChannelFilter, removeExcludeChannelFilter, addExcludeUserFilter, removeExcludeUserFilter,
    refresh: () => request('replace'),
    loadOlder: () => request('older'),
    loadMore: () => request('older'),
  };
}
