import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { api, fetchMe, getBridge, type CoreStatus, type NotificationItem, type TabKey, type ThreadDetail, type ThreadSummary } from '../api';
import type { SearchHitItem } from '../components/SearchWorkspace';
import type { ExtendedPassport } from '../components/StickyPassport';

type ApiDynamic = Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>;
type Setter<T> = Dispatch<SetStateAction<T>>;
const callEnrich = (id: string) => ((api as unknown as ApiDynamic).enrichThreadPassport ?? api.enrich)?.(id) ?? api.enrich(id);

function mergePassport(baseP: ExtendedPassport | null, data: ExtendedPassport | null): ExtendedPassport | null {
  if (!data) return baseP;
  return { ...baseP, ...data, channel_name: data.channel_name ?? baseP?.channel_name, resolved_display_name: data.resolved_display_name ?? baseP?.resolved_display_name, is_dm: data.is_dm ?? baseP?.is_dm, pains: data.pains?.length ? data.pains : (baseP?.pains ?? []) };
}

function useCoreSync(reloadKey: number, setReloadKey: Setter<number>, setNotice: Setter<string | null>, setError: Setter<string | null>) {
  const [meta, setMeta] = useState<{ status: CoreStatus | null; meUser: string | null; mmUrl: string; autoEnrich: boolean }>({ status: null, meUser: null, mmUrl: '', autoEnrich: false });
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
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
    const offA = getBridge().onEvent((ev) => {
      if (ev?.title || ev?.body) setNotice(`${ev.title ?? 'Событие'}: ${ev.body ?? ''}`.trim());
      setReloadKey((k) => k + 1);
    });
    const w = window as unknown as { mostiq?: { onCoreEvent?: (cb: (p: unknown) => void) => () => void } };
    const offB = w.mostiq?.onCoreEvent?.((ev: unknown) => {
      const t = (ev as { type?: string })?.type;
      if (t === 'mm.session.updated' || t === 'mm.synced' || t === 'core.ready') { setError(null); setReloadKey((k) => k + 1); }
    });
    return () => { offA(); offB?.(); };
  }, []);
  return { ...meta, notifications, setNotifications };
}

function useInboxAndThread(tab: TabKey, reloadKey: number, autoEnrichEnabled: boolean, setError: Setter<string | null>) {
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [passport, setPassport] = useState<ExtendedPassport | null>(null);
  const [target, setTarget] = useState<{ messageId: string | null; nonce: number }>({ messageId: null, nonce: 0 });
  const autoEnrichedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    api.inbox(tab).then((res) => {
      if (!alive) return;
      setError(null); setThreads(res.threads);
      setSelectedId((prev) => (prev && res.threads.some((item) => item.id === prev) ? prev : res.threads[0]?.id ?? null));
    }).catch((err) => { if (alive) setError(String(err)); });
    return () => { alive = false; };
  }, [tab, reloadKey]);
  useEffect(() => {
    if (!selectedId) { setDetail(null); setPassport(null); return; }
    let alive = true;
    api.thread(selectedId, { limit: target.messageId ? 500 : 200, expandBursts: true }).then((threadData) => {
      if (!alive) return;
      setError(null); setDetail(threadData);
      const merged = mergePassport(null, threadData.passport as ExtendedPassport);
      setPassport(merged);
      if (autoEnrichEnabled && threadData.messages.length > 0 && !merged?.enriched_at && merged?.auto_generated !== false && !autoEnrichedRef.current.has(selectedId)) {
        autoEnrichedRef.current.add(selectedId);
        void callEnrich(selectedId).then((u) => { if (alive && u) setPassport((p) => mergePassport(p, u as ExtendedPassport)); }).catch(() => {});
      }
    }).catch((err) => { if (alive) setError(String(err)); });
    return () => { alive = false; };
  }, [selectedId, reloadKey, autoEnrichEnabled]);
  return { threads, setThreads, selectedId, setSelectedId, detail, setDetail, passport, setPassport, target, setTarget };
}

function useSearchState(onOpenSearch: (() => void) | undefined, onNavigateHit: (threadId: string, messageId: string) => void) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLlm, setSearchLlm] = useState(false);
  const [visitedIds, setVisitedIds] = useState<Record<string, boolean>>({});
  const [res, setRes] = useState<{ hits: SearchHitItem[]; answer: string | null; loading: boolean; error: string | null }>({ hits: [], answer: null, loading: false, error: null });
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const onOpenRef = useRef(onOpenSearch); onOpenRef.current = onOpenSearch;
  const openSearch = useCallback(() => { onOpenRef.current?.(); searchInputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) { setRes((p) => ({ ...p, hits: [], answer: null, loading: false })); return; }
    let alive = true;
    setRes((p) => ({ ...p, loading: true, error: null }));
    const timer = setTimeout(() => {
      const apiMap = api as unknown as ApiDynamic;
      (apiMap.search ? apiMap.search(trimmed, { llm: searchLlm }) : api.search(trimmed)).then((raw) => {
        if (!alive) return;
        const data = raw as { hits?: SearchHitItem[]; llm_answer?: string; answer?: string };
        setRes({ hits: data.hits ?? [], answer: data.llm_answer ?? data.answer ?? null, loading: false, error: null });
      }).catch((err) => { if (alive) setRes((p) => ({ ...p, loading: false, error: String(err) })); });
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [searchQuery, searchLlm]);
  const handleSelectHit = useCallback((hit: SearchHitItem) => {
    setVisitedIds((prev) => ({ ...prev, [hit.message_id]: true }));
    onNavigateHit(hit.thread_id, hit.message_id);
    const apiMap = api as unknown as ApiDynamic, payload = { query: searchQuery.trim(), message_id: hit.message_id, thread_id: hit.thread_id };
    const bridge = getBridge() as unknown as { request?: (m: string, p: string, b?: unknown) => Promise<unknown> };
    void (typeof apiMap.markSearchVisited === 'function' ? apiMap.markSearchVisited(payload) : bridge.request?.('POST', '/search/visited', payload))?.catch(() => {});
  }, [onNavigateHit, searchQuery]);
  return { searchQuery, setSearchQuery, searchLlm, setSearchLlm, searchHits: res.hits, searchLlmAnswer: res.answer, visitedIds, searchLoading: res.loading, searchError: res.error, searchInputRef, openSearch, handleSelectHit };
}

function useSessionActions(data: ReturnType<typeof useInboxAndThread>, setNotifications: Setter<NotificationItem[]>, setNotice: Setter<string | null>, setError: Setter<string | null>, setReloadKey: Setter<number>) {
  const [enriching, setEnriching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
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
      setError(null);
      setNotice(updated?.llm_model ? `Саммаризация обновлена (${updated.llm_model})` : 'Саммаризация треда обновлена');
    } catch (err) { setError(`Ошибка саммаризации (LLM): ${err instanceof Error ? err.message : String(err)} — проверьте Настройки → LLM (GigaGateway)`); }
    finally { setEnriching(false); }
  }, [selectedId]);
  const triage = useCallback(async (action: string) => {
    if (selectedId) try { await api.triage(selectedId, action); setReloadKey((k) => k + 1); } catch (err) { setError(String(err)); }
  }, [selectedId]);
  const dismissNotification = useCallback(async (id: string) => {
    try { await api.notificationAction(id, 'dismiss'); setNotifications((prev) => prev.filter((i) => i.id !== id)); } catch (err) { setError(String(err)); }
  }, []);
  const loadMoreMessages = useCallback(async () => {
    if (!selectedId || !detail?.has_more_before || !detail?.oldest_seq || loadingMore) return;
    setLoadingMore(true);
    try {
      const older = await api.thread(selectedId, { limit: 200, beforeSeq: detail.oldest_seq, expandBursts: true });
      data.setDetail((prev) => (!prev || prev.id !== selectedId ? prev : {
        ...prev, messages: [...older.messages, ...prev.messages].slice(0, 1500), has_more_before: older.has_more_before, oldest_seq: older.oldest_seq,
      }));
    } catch (err) { setError(String(err)); } finally { setLoadingMore(false); }
  }, [selectedId, detail?.has_more_before, detail?.oldest_seq, loadingMore]);
  return { enriching, loadingMore, savePassport, enrich, triage, dismissNotification, loadMoreMessages };
}

export function useThreadSession(onOpenSearch?: () => void) {
  const [tab, setTab] = useState<TabKey>('needs_reply');
  const [navMode, setNavMode] = useState<'inbox' | 'channels'>('inbox');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const core = useCoreSync(reloadKey, setReloadKey, setNotice, setError);
  const data = useInboxAndThread(tab, reloadKey, core.autoEnrich, setError);
  const navigateHit = useCallback((threadId: string, messageId: string) => {
    data.setSelectedId(threadId); data.setTarget((t) => ({ messageId, nonce: t.nonce + 1 })); setNavMode('inbox');
  }, []);
  const search = useSearchState(onOpenSearch, navigateHit);
  const actions = useSessionActions(data, core.setNotifications, setNotice, setError, setReloadKey);
  const selectThread = useCallback((id: string) => { data.setTarget((t) => ({ ...t, messageId: null })); data.setSelectedId(id); }, []);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const selectedThread = data.threads.find((item) => item.id === data.selectedId);
  const threadStatus = data.detail?.triage_status ?? selectedThread?.triage_status;
  const lastIsMe = Boolean(data.detail?.last_is_me ?? selectedThread?.last_is_me);
  const canMarkReply = !lastIsMe && threadStatus !== 'no_reply_needed' && (threadStatus !== 'answered' || Boolean(data.detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason));
  const meName = core.meUser || (core.status as (CoreStatus & { me?: { username?: string } }) | null)?.me?.username || 'me';
  return {
    tab, setTab, navMode, setNavMode, threads: data.threads, selectedId: data.selectedId, setSelectedId: data.setSelectedId,
    selectThread, detail: data.detail, passport: data.passport, status: core.status, meUser: core.meUser, meName, mmUrl: core.mmUrl,
    notifications: core.notifications, notice, setNotice, error, setError, reloadKey, setReloadKey, reload,
    targetMessageId: data.target.messageId, scrollNonce: data.target.nonce, selectedThread, threadStatus, lastIsMe, canMarkReply,
    ...search, ...actions,
  };
}
