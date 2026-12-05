import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { api, apiFetch, fetchMe, getBridge, type CoreStatus, type ExtendedPassport, type NotificationItem, type TabKey, type ThreadDetail, type ThreadSummary } from '../api';
import { refreshCrtProjection } from '../api/batch2';
import type { SearchHitItem } from '../components/SearchWorkspace';
import { getActiveTeamIdSnapshot, subscribeActiveTeam } from '../lib/activeTeam';
import { parseNavigateChannelEvent, parseNavigateEvent } from '../lib/navTarget';
import { clearThreadUnreadInList, markThreadViewedRequest } from '../lib/threadView';
import { EMPTY_CRT, buildThreadsInboxPath, formatCrtStatus, mergeMessagesUnique, mergePassport, parseThreadsPage, type CrtMeta, type NavMode, type ThreadsViewMode } from './threadSessionHelpers';

export type { NavMode, ThreadsViewMode };
type ApiDynamic = Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>;
type Setter<T> = Dispatch<SetStateAction<T>>;
const BUFFER_CAP = 600, REFETCH_COALESCE_MS = 1000;
const IGNORED_EVENTS = new Set(['ui.workspace.updated', 'ui.settings.updated', 'settings.updated', 'llm.status', 'search.visited', 'notification.created', 'notification.action', 'ui.quote_selection', 'index.progress', 'indexer.status']);
const callEnrich = (id: string) => ((api as unknown as ApiDynamic).enrichThreadPassport ?? api.enrich)?.(id) ?? api.enrich(id);

export interface ThreadSessionOptions {
  onNavigateChannel?: (channelId: string, postId?: string | null) => void;
  onExternalNavigateThread?: () => void;
}
function useCoreSync(reloadKey: number, setReloadKey: Setter<number>, setNotice: Setter<string | null>, setError: Setter<string | null>, onThreadUpdated: (threadId?: string) => void, onNavigateThread: (threadId: string, postId?: string | null) => void, onNavigateChannel: (channelId: string, postId?: string | null) => void) {
  const [meta, setMeta] = useState<{ status: CoreStatus | null; meUser: string | null; mmUrl: string; autoEnrich: boolean }>({ status: null, meUser: null, mmUrl: '', autoEnrich: false });
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const threadUpdatedRef = useRef(onThreadUpdated); threadUpdatedRef.current = onThreadUpdated;
  const navigateRef = useRef(onNavigateThread); navigateRef.current = onNavigateThread;
  const navigateChannelRef = useRef(onNavigateChannel); navigateChannelRef.current = onNavigateChannel;
  useEffect(() => {
    let alive = true, wasStarting = false, retryTimer: ReturnType<typeof setTimeout> | null = null;
    const loadStatus = () => api.status().then((v) => {
      if (!alive) return;
      setMeta((m) => ({ ...m, status: v }));
      if (v.state === 'starting') { wasStarting = true; retryTimer = setTimeout(loadStatus, 1000); }
      else if (wasStarting) { setError(null); setReloadKey((k) => k + 1); }
    }).catch(() => {});
    loadStatus();
    fetchMe().then((m) => { const mm = m as { username?: string; user?: { username?: string } }; const u = mm?.user?.username ?? mm?.username; if (alive && u) setMeta((p) => ({ ...p, meUser: u })); }).catch(() => {});
    api.notifications().then((r) => { if (alive) setNotifications(r.notifications); }).catch(() => {});
    void getBridge().request<{ mm_url?: string }>('/mm/session').then((r) => { if (alive && r?.mm_url) setMeta((p) => ({ ...p, mmUrl: r.mm_url! })); }).catch(() => {});
    void getBridge().request<{ settings?: { auto_enrich_enabled?: boolean }; auto_enrich_enabled?: boolean }>('/settings/llm').then((r) => { if (alive) setMeta((p) => ({ ...p, autoEnrich: Boolean(r?.settings?.auto_enrich_enabled ?? r?.auto_enrich_enabled) })); }).catch(() => {});
    return () => { alive = false; if (retryTimer) clearTimeout(retryTimer); };
  }, [reloadKey]);
  useEffect(() => {
    let lastFlushAt = 0, timer: ReturnType<typeof setTimeout> | null = null, pendingAny = false;
    const pendingIds = new Set<string>();
    const flush = () => {
      timer = null; lastFlushAt = Date.now();
      if (pendingAny) threadUpdatedRef.current(undefined);
      else for (const tid of pendingIds) threadUpdatedRef.current(tid);
      pendingAny = false; pendingIds.clear();
      setReloadKey((k) => k + 1);
    };
    const scheduleReload = (threadId?: string, touchThread = false) => {
      if (touchThread) { if (threadId) pendingIds.add(threadId); else pendingAny = true; }
      if (timer !== null) return;
      const since = Date.now() - lastFlushAt;
      const delay = lastFlushAt === 0 || since >= REFETCH_COALESCE_MS ? REFETCH_COALESCE_MS : REFETCH_COALESCE_MS - since;
      timer = setTimeout(flush, delay);
    };
    const handleEvent = (raw: unknown) => {
      const ev = raw as { type?: string; thread_id?: string; title?: string; body?: string } | null;
      const t = ev?.type;
      if (!t || IGNORED_EVENTS.has(t) || t.startsWith('notification.')) return;
      if (t === 'ui.navigate_thread') { const nav = parseNavigateEvent(ev); if (nav) navigateRef.current(nav.threadId, nav.postId); return; }
      if (t === 'ui.navigate_channel') { const chNav = parseNavigateChannelEvent(ev); if (chNav) navigateChannelRef.current(chNav.channelId, chNav.postId); return; }
      if (t === 'thread_updated' || t === 'threads.updated' || t === 'posts.created') { scheduleReload(ev.thread_id, true); return; }
      if (t === 'mm.session.updated' || t === 'mm.synced' || t === 'core.ready' || t === 'crt.updated') { setError(null); scheduleReload(); return; }
      if (ev.title || ev.body) setNotice(`${ev.title ?? 'Событие'}: ${ev.body ?? ''}`.trim());
      scheduleReload();
    };
    const offA = getBridge().onEvent(handleEvent);
    const w = window as unknown as { mmApi?: { onEvent?: unknown }; mostiq?: { onCoreEvent?: (cb: (p: unknown) => void) => () => void } };
    const offB = w.mmApi?.onEvent ? undefined : w.mostiq?.onCoreEvent?.(handleEvent);
    return () => { offA(); offB?.(); if (timer !== null) clearTimeout(timer); };
  }, []);
  return { ...meta, notifications, setNotifications };
}

function useInboxAndThread(tab: TabKey, threadsMode: ThreadsViewMode, crtTab: 'all' | 'unreads' | 'favorites', activeTeamId: string, reloadKey: number, threadReloadKey: number, autoEnrichEnabled: boolean, setError: Setter<string | null>, setNotice: Setter<string | null>, pinnedThreadIdRef: MutableRefObject<string | null>) {
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const threadsRef = useRef(threads); threadsRef.current = threads;
  const [crtMeta, setCrtMeta] = useState<CrtMeta>(EMPTY_CRT);
  const [threadsLoadingMore, setThreadsLoadingMore] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [passport, setPassport] = useState<ExtendedPassport | null>(null);
  const [target, setTarget] = useState<{ messageId: string | null; nonce: number }>({ messageId: null, nonce: 0 });
  const autoEnrichedRef = useRef<Set<string>>(new Set());
  const selectedIdRef = useRef<string | null>(null); selectedIdRef.current = selectedId;

  useEffect(() => {
    let alive = true;
    const applyList = (list: ThreadSummary[], meta: CrtMeta) => {
      if (!alive) return;
      setError(null); setThreads(list); setCrtMeta(meta);
      setSelectedId((prev) => {
        if (prev && (list.some((item) => item.id === prev) || pinnedThreadIdRef.current === prev)) return prev;
        const first = list[0];
        if (first) setTarget((t) => ({ messageId: first.focus_post_id ?? first.target_message_id ?? null, nonce: t.nonce + 1 }));
        return first?.id ?? null;
      });
    };
    if (tab === 'threads') {
      apiFetch<unknown>(buildThreadsInboxPath({ mode: threadsMode, crtTab, teamId: activeTeamId })).then((raw) => { const p = parseThreadsPage(raw, threadsMode); applyList(p.threads, p.meta); }).catch((err) => { if (alive) setError(String(err)); });
    } else {
      api.inbox(tab, activeTeamId ? { teamId: activeTeamId } : {}).then((res) => applyList(res.threads, EMPTY_CRT)).catch((err) => { if (alive) setError(String(err)); });
    }
    return () => { alive = false; };
  }, [tab, threadsMode, crtTab, activeTeamId, reloadKey]);

  const loadMoreThreads = useCallback(async () => {
    if (tab !== 'threads' || threadsLoadingMore || (!crtMeta.hasMore && !crtMeta.nextCursor)) return;
    setThreadsLoadingMore(true);
    try {
      const byCursor = threadsMode === 'crt' && Boolean(crtMeta.nextCursor);
      const path = buildThreadsInboxPath({ mode: threadsMode, crtTab, teamId: activeTeamId, cursor: byCursor ? crtMeta.nextCursor : null, offset: threads.length, limit: byCursor ? 200 : 500 });
      const parsed = parseThreadsPage(await apiFetch<unknown>(path), threadsMode);
      setThreads((prev) => { const seen = new Set(prev.map((t) => t.id)); return [...prev, ...parsed.threads.filter((t) => t.id && !seen.has(t.id))]; });
      setCrtMeta(parsed.meta);
    } catch (err) { setError(String(err)); } finally { setThreadsLoadingMore(false); }
  }, [tab, threadsMode, crtTab, activeTeamId, threads.length, threadsLoadingMore, crtMeta.hasMore, crtMeta.nextCursor]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); setPassport(null); return; }
    let alive = true;
    api.thread(selectedId, { limit: 200, focusPostId: target.messageId ?? null, expandBursts: true }).then((threadData) => {
      if (!alive) return;
      setError(null); setDetail(threadData);
      const merged = mergePassport(null, threadData.passport as ExtendedPassport);
      setPassport(merged);
      if (autoEnrichEnabled && threadData.messages.length > 0 && !merged?.enriched_at && merged?.auto_generated !== false && !autoEnrichedRef.current.has(selectedId)) {
        autoEnrichedRef.current.add(selectedId);
        void callEnrich(selectedId).then((u) => { if (alive && u) setPassport((p) => mergePassport(p, u as ExtendedPassport)); }).catch(() => {});
      }
    }).catch((err) => {
      if (!alive) return;
      const text = String(err);
      if (target.messageId && /FOCUS_POST_NOT_FOUND|404|not found/i.test(text)) {
        setTarget((t) => ({ messageId: null, nonce: t.nonce + 1 }));
        setNotice('Сообщение из уведомления недоступно — открыт тред целиком');
        return;
      }
      setError(text);
    });
    return () => { alive = false; };
  }, [selectedId, reloadKey, threadReloadKey, autoEnrichEnabled, target.messageId, target.nonce]);

  return { threads, threadsRef, setThreads, crtMeta, setCrtMeta, threadsLoadingMore, loadMoreThreads, selectedId, setSelectedId, selectedIdRef, detail, setDetail, passport, setPassport, target, setTarget };
}

function useSearchState(onOpenSearch: (() => void) | undefined, onNavigateHit: (threadId: string, messageId: string) => void) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLlm, setSearchLlm] = useState(false);
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const [visitedIds, setVisitedIds] = useState<Record<string, boolean>>({});
  const [res, setRes] = useState<{ hits: SearchHitItem[]; answer: string | null; loading: boolean; error: string | null; fastMode: boolean; latencyMs: number | null }>({ hits: [], answer: null, loading: false, error: null, fastMode: false, latencyMs: null });
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const onOpenRef = useRef(onOpenSearch); onOpenRef.current = onOpenSearch;
  const openSearch = useCallback(() => { onOpenRef.current?.(); setSearchFocusSignal((n) => n + 1); searchInputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); } };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) { setRes((p) => ({ ...p, hits: [], answer: null, loading: false, error: null })); return; }
    let alive = true;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setRes((p) => ({ ...p, loading: true, error: null }));
    const timer = setTimeout(() => {
      const apiMap = api as unknown as ApiDynamic;
      const req = apiMap.search ? apiMap.search(trimmed, { llm: searchLlm, signal: controller?.signal }) : api.search(trimmed, { llm: searchLlm, signal: controller?.signal });
      req.then((raw) => {
        if (!alive) return;
        const data = raw as { hits?: SearchHitItem[]; llm_answer?: string; answer?: string; llm_fast_mode?: boolean; llm_latency_ms?: number };
        setRes({ hits: data.hits ?? [], answer: data.llm_answer ?? data.answer ?? null, loading: false, error: null, fastMode: Boolean(data.llm_fast_mode), latencyMs: typeof data.llm_latency_ms === 'number' ? data.llm_latency_ms : null });
      }).catch((err) => { if (!alive || (err instanceof DOMException && err.name === 'AbortError')) return; setRes((p) => ({ ...p, loading: false, error: String(err) })); });
    }, 120);
    return () => { alive = false; clearTimeout(timer); controller?.abort(); };
  }, [searchQuery, searchLlm]);
  const handleSelectHit = useCallback((hit: SearchHitItem) => {
    setVisitedIds((prev) => ({ ...prev, [hit.message_id]: true })); onNavigateHit(hit.thread_id, hit.message_id);
    const apiMap = api as unknown as ApiDynamic, payload = { query: searchQuery.trim(), message_id: hit.message_id, thread_id: hit.thread_id };
    const bridge = getBridge() as unknown as { request?: (m: string, p: string, b?: unknown) => Promise<unknown> };
    void (typeof apiMap.markSearchVisited === 'function' ? apiMap.markSearchVisited(payload) : bridge.request?.('POST', '/search/visited', payload))?.catch(() => {});
  }, [onNavigateHit, searchQuery]);
  return { searchQuery, setSearchQuery, searchLlm, setSearchLlm, searchHits: res.hits, searchLlmAnswer: res.answer, searchFastMode: res.fastMode, searchLatencyMs: res.latencyMs, visitedIds, searchLoading: res.loading, searchError: res.error, searchFocusSignal, searchInputRef, openSearch, handleSelectHit };
}

function useSessionActions(data: ReturnType<typeof useInboxAndThread>, setNotifications: Setter<NotificationItem[]>, setNotice: Setter<string | null>, setError: Setter<string | null>, setReloadKey: Setter<number>, setThreadsMode: Setter<ThreadsViewMode>) {
  const [enriching, setEnriching] = useState(false), [loadingMore, setLoadingMore] = useState(false), [crtRefreshing, setCrtRefreshing] = useState(false);
  const { selectedId, detail } = data;
  const savePassport = useCallback(async (patch: Record<string, unknown>) => {
    if (selectedId) try { data.setPassport((await api.savePassport(selectedId, patch as never)) as ExtendedPassport); } catch (err) { setError(String(err)); }
  }, [selectedId]);
  const enrich = useCallback(async () => {
    if (!selectedId) return;
    setEnriching(true);
    try {
      const updated = (await callEnrich(selectedId)) as ExtendedPassport;
      data.setPassport((prev) => mergePassport(prev, updated));
      if (updated?.title) data.setThreads((prev) => prev.map((t) => (t.id === selectedId ? { ...t, title: updated.title || t.title } : t)));
      setError(null); setNotice(updated?.llm_model ? `Саммаризация обновлена (${updated.llm_model})` : 'Саммаризация треда обновлена');
    } catch (err) { setError(`Ошибка саммаризации (LLM): ${err instanceof Error ? err.message : String(err)} — проверьте Настройки → LLM (GigaGateway)`); }
    finally { setEnriching(false); }
  }, [selectedId]);
  const triage = useCallback(async (action: string) => { if (selectedId) try { await api.triage(selectedId, action); setReloadKey((k) => k + 1); } catch (err) { setError(String(err)); } }, [selectedId]);
  const dismissNotification = useCallback(async (id: string) => { try { await api.notificationAction(id, 'dismiss'); setNotifications((prev) => prev.filter((i) => i.id !== id)); } catch (err) { setError(String(err)); } }, []);
  const refreshCrt = useCallback(async () => {
    if (crtRefreshing) return;
    setCrtRefreshing(true);
    try {
      const res = await refreshCrtProjection();
      setThreadsMode('crt'); setError(null); setNotice(`MM CRT обновлён (${res.synced}/${res.total})`); setReloadKey((k) => k + 1);
    } catch (err) { setError(String(err)); } finally { setCrtRefreshing(false); }
  }, [crtRefreshing]);
  const loadMoreMessages = useCallback(async () => {
    if (!selectedId || !detail?.has_more_before || !detail?.oldest_seq || loadingMore) return;
    setLoadingMore(true);
    try {
      const older = await api.thread(selectedId, { limit: 200, beforeSeq: detail.oldest_seq, expandBursts: true });
      data.setDetail((prev) => {
        if (!prev || prev.id !== selectedId) return prev;
        const merged = mergeMessagesUnique(older.messages, prev.messages), trimmed = merged.length > BUFFER_CAP, messages = trimmed ? merged.slice(0, BUFFER_CAP) : merged;
        return { ...prev, messages, has_more_before: older.has_more_before, has_more_after: Boolean(prev.has_more_after || trimmed), oldest_seq: older.oldest_seq ?? messages[0]?.seq ?? prev.oldest_seq, newest_seq: messages[messages.length - 1]?.seq ?? prev.newest_seq };
      });
    } catch (err) { setError(String(err)); } finally { setLoadingMore(false); }
  }, [selectedId, detail?.has_more_before, detail?.oldest_seq, loadingMore]);
  const loadAfterMessages = useCallback(async () => {
    if (!selectedId || !detail?.has_more_after || !detail?.newest_seq || loadingMore) return;
    setLoadingMore(true);
    try {
      const newer = await api.thread(selectedId, { limit: 200, afterSeq: detail.newest_seq, expandBursts: true });
      data.setDetail((prev) => {
        if (!prev || prev.id !== selectedId) return prev;
        const merged = mergeMessagesUnique(prev.messages, newer.messages), trimmed = merged.length > BUFFER_CAP, messages = trimmed ? merged.slice(-BUFFER_CAP) : merged;
        return { ...prev, messages, has_more_before: Boolean(prev.has_more_before || trimmed), has_more_after: newer.has_more_after, oldest_seq: messages[0]?.seq ?? prev.oldest_seq, newest_seq: newer.newest_seq ?? messages[messages.length - 1]?.seq ?? prev.newest_seq };
      });
    } catch (err) { setError(String(err)); } finally { setLoadingMore(false); }
  }, [selectedId, detail?.has_more_after, detail?.newest_seq, loadingMore]);
  return { enriching, loadingMore, crtRefreshing, savePassport, enrich, triage, dismissNotification, refreshCrt, loadMoreMessages, loadAfterMessages };
}

export function useThreadSession(onOpenSearch?: () => void, options?: ThreadSessionOptions) {
  const activeTeamId = useSyncExternalStore(subscribeActiveTeam, getActiveTeamIdSnapshot, () => '');
  const [tab, setTab] = useState<TabKey>('needs_reply'), [threadsMode, setThreadsMode] = useState<ThreadsViewMode>('crt'), [crtTab, setCrtTab] = useState<'all' | 'unreads' | 'favorites'>('all'), [navMode, setNavMode] = useState<NavMode>('inbox');
  const [cameFromSearch, setCameFromSearch] = useState(false), [notice, setNotice] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0), [threadReloadKey, setThreadReloadKey] = useState(0);
  const optionsRef = useRef(options); optionsRef.current = options;
  const pinnedThreadIdRef = useRef<string | null>(null);
  const selectedIdHookRef = useRef<string | null>(null), navToThreadRef = useRef<(id: string, postId?: string | null) => void>(() => {});
  const onThreadUpdated = useCallback((tid?: string) => { if (!tid || tid === selectedIdHookRef.current) setThreadReloadKey((k) => k + 1); }, []);
  const onNavigateThread = useCallback((tid: string, postId?: string | null) => navToThreadRef.current(tid, postId), []);
  const onNavigateChannel = useCallback((cid: string, postId?: string | null) => optionsRef.current?.onNavigateChannel?.(cid, postId), []);
  const core = useCoreSync(reloadKey, setReloadKey, setNotice, setError, onThreadUpdated, onNavigateThread, onNavigateChannel);
  const data = useInboxAndThread(tab, threadsMode, crtTab, activeTeamId, reloadKey, threadReloadKey, core.autoEnrich, setError, setNotice, pinnedThreadIdRef);
  selectedIdHookRef.current = data.selectedId;
  const markViewed = useCallback((threadId: string) => {
    const t = data.threadsRef.current.find((x) => x.id === threadId);
    if (((t?.unread_count ?? t?.unread ?? 0) as number) > 0) data.setCrtMeta((m) => (m.unreadTotal == null ? m : { ...m, unreadTotal: Math.max(0, m.unreadTotal - 1) }));
    data.setThreads((prev) => clearThreadUnreadInList(prev, threadId));
    void markThreadViewedRequest(threadId).catch(() => {});
  }, [data.setThreads]);
  navToThreadRef.current = (threadId: string, postId?: string | null) => { pinnedThreadIdRef.current = threadId; setTab('threads'); setCrtTab('all'); setNavMode('inbox'); setCameFromSearch(false); optionsRef.current?.onExternalNavigateThread?.(); markViewed(threadId); data.setSelectedId(threadId); data.setTarget((t) => ({ messageId: postId ?? null, nonce: t.nonce + 1 })); };
  const setTabManual = useCallback((next: TabKey) => { pinnedThreadIdRef.current = null; setTab(next); }, []);
  const navigateHit = useCallback((threadId: string, messageId: string) => { pinnedThreadIdRef.current = null; markViewed(threadId); data.setSelectedId(threadId); data.setTarget((t) => ({ messageId, nonce: t.nonce + 1 })); setNavMode('inbox'); setCameFromSearch(true); }, [markViewed]);
  const handleOpenSearch = useCallback(() => { setNavMode('search'); setCameFromSearch(false); onOpenSearch?.(); }, [onOpenSearch]);
  const returnToSearch = useCallback(() => { setNavMode('search'); setCameFromSearch(false); }, []);
  const search = useSearchState(handleOpenSearch, navigateHit);
  const actions = useSessionActions(data, core.setNotifications, setNotice, setError, setReloadKey, setThreadsMode);
  const selectThread = useCallback((id: string, focusPostId?: string | null) => {
    pinnedThreadIdRef.current = null;
    const fallbackFocus = focusPostId !== undefined ? focusPostId : (data.threads.find((item) => item.id === id)?.focus_post_id ?? null);
    markViewed(id);
    data.setTarget((t) => ({ messageId: fallbackFocus ?? null, nonce: t.nonce + 1 })); data.setSelectedId(id); setCameFromSearch(false);
    if (navMode === 'search' || navMode === 'feed') setNavMode('inbox');
  }, [data.threads, markViewed, navMode]);
  const toggleThreadsMode = useCallback(() => setThreadsMode((m) => (m === 'crt' ? 'all_threads' : 'crt')), []);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const selectedThread = data.threads.find((item) => item.id === data.selectedId);
  const threadStatus = data.detail?.triage_status ?? selectedThread?.triage_status;
  const lastIsMe = Boolean(data.detail?.last_is_me ?? selectedThread?.last_is_me);
  const canMarkReply = !lastIsMe && threadStatus !== 'no_reply_needed' && (threadStatus !== 'answered' || Boolean(data.detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason));
  const meName = core.meUser || (core.status as (CoreStatus & { me?: { username?: string } }) | null)?.me?.username || 'me';
  const unreadThreadsCount = useMemo(() => data.crtMeta.unreadTotal ?? data.threads.filter((item) => (item.unread_count ?? 0) > 0).length, [data.crtMeta.unreadTotal, data.threads]);
  return {
    tab, setTab: setTabManual, threadsMode, setThreadsMode, crtTab, setCrtTab, unreadThreadsCount, toggleThreadsMode, crtStatusText: formatCrtStatus(threadsMode, data.crtMeta),
    crtSource: data.crtMeta.source, crtStaleOrEmpty: data.crtMeta.staleOrEmpty, crtFallbackLocal: data.crtMeta.fallbackLocal,
    crtTotal: data.crtMeta.total, crtHasMore: data.crtMeta.hasMore, threadsLoadingMore: data.threadsLoadingMore, loadMoreThreads: data.loadMoreThreads,
    navMode, setNavMode, cameFromSearch, returnToSearch, threads: data.threads, selectedId: data.selectedId, setSelectedId: data.setSelectedId,
    selectThread, openPinnedThread: onNavigateThread, detail: data.detail, passport: data.passport, status: core.status, meUser: core.meUser, meName, mmUrl: core.mmUrl,
    notifications: core.notifications, notice, setNotice, error, setError, reloadKey, setReloadKey, reload,
    targetMessageId: data.target.messageId, scrollNonce: data.target.nonce, selectedThread, threadStatus, lastIsMe, canMarkReply,
    ...search, ...actions,
  };
}
