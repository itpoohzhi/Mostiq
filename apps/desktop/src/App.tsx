import { useCallback, useEffect, useRef, useState } from 'react';
import { api, fetchMe, getBridge, type CoreStatus, type NotificationItem, type TabKey, type ThreadDetail, type ThreadSummary } from './api';
import { Tabs, ThreadList } from './components/Navigation';
import ChannelBrowser from './components/ChannelBrowser';
import DraftComposer from './components/DraftComposer';
import MessageFeed from './components/MessageFeed';
import NotificationStack from './components/NotificationStack';
import StickyPassport, { type ExtendedPassport } from './components/StickyPassport';
import TopBar from './components/TopBar';
import TriageBar from './components/TriageBar';
import SidePanel, { type SidePanelTab } from './components/SidePanel';
import type { SearchHitItem } from './components/SearchWorkspace';
import type { ChannelSettings } from './components/SettingsPanel';
import { useTheme } from './hooks/useTheme';

type ApiDynamic = Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>;

function mergePassport(baseP: ExtendedPassport | null, data: ExtendedPassport | null): ExtendedPassport | null {
  if (!data) return baseP;
  return { ...baseP, ...data, channel_name: data.channel_name ?? baseP?.channel_name, resolved_display_name: data.resolved_display_name ?? baseP?.resolved_display_name, is_dm: data.is_dm ?? baseP?.is_dm, pains: data.pains?.length ? data.pains : (baseP?.pains ?? []) };
}

export default function App() {
  const [tab, setTab] = useState<TabKey>('needs_reply');
  const [navMode, setNavMode] = useState<'inbox' | 'channels'>('inbox');
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [passport, setPassport] = useState<ExtendedPassport | null>(null);
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const [meUser, setMeUser] = useState<string | null>(null);
  const [mmUrl, setMmUrl] = useState('');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [sidePanelOpen, setSidePanelOpen] = useState(true);
  const [sideTab, setSideTab] = useState<SidePanelTab>('search');
  const [focusSignal] = useState(0);
  const [targetMessageId, setTargetMessageId] = useState<string | null>(null);
  const [scrollNonce, setScrollNonce] = useState(0);
  const autoEnrichedRef = useRef<Set<string>>(new Set());
  const [autoEnrichEnabled, setAutoEnrichEnabled] = useState(false);
  const [channelOverrides, setChannelOverrides] = useState<Record<string, ChannelSettings>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLlm, setSearchLlm] = useState(false);
  const [searchHits, setSearchHits] = useState<SearchHitItem[]>([]);
  const [searchLlmAnswer, setSearchLlmAnswer] = useState<string | null>(null);
  const [visitedIds, setVisitedIds] = useState<Record<string, boolean>>({});
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const { theme, statusText: themeStatusText, setTheme } = useTheme(status?.state === 'ready');

  useEffect(() => {
    let alive = true;
    api.inbox(tab).then((result) => {
      if (!alive) return;
      setError(null);
      setThreads(result.threads);
      setSelectedId((prev) => (prev && result.threads.some((item) => item.id === prev) ? prev : result.threads[0]?.id ?? null));
    }).catch((err) => { if (alive) setError(String(err)); });
    return () => { alive = false; };
  }, [tab, reloadKey]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); setPassport(null); return; }
    let alive = true;
    api.thread(selectedId, { limit: targetMessageId ? 500 : 200 }).then((threadData) => {
      if (!alive) return;
      setError(null);
      setDetail(threadData);
      const merged = mergePassport(null, threadData.passport as ExtendedPassport);
      setPassport(merged);
      if (autoEnrichEnabled && threadData.messages.length > 0 && !merged?.enriched_at && merged?.auto_generated !== false && !autoEnrichedRef.current.has(selectedId)) {
        autoEnrichedRef.current.add(selectedId);
        const fn = (api as unknown as ApiDynamic).enrichThreadPassport ?? api.enrich;
        void fn?.(selectedId).then((u) => { if (alive && u) setPassport((p) => mergePassport(p, u as ExtendedPassport)); }).catch(() => {});
      }
    }).catch((err) => { if (alive) setError(String(err)); });
    return () => { alive = false; };
  }, [selectedId, reloadKey, autoEnrichEnabled]);

  useEffect(() => {
    let alive = true;
    let wasStarting = false;
    const loadStatus = () => api.status().then((v) => {
      if (!alive) return;
      setStatus(v);
      if (v.state === 'starting') { wasStarting = true; setTimeout(loadStatus, 1000); }
      else if (wasStarting) { setError(null); setReloadKey((k) => k + 1); }
    }).catch(() => {});
    loadStatus();
    fetchMe().then((m) => { const mm = m as { username?: string; user?: { username?: string } }; const u = mm?.user?.username ?? mm?.username; if (alive && u) setMeUser(u); }).catch(() => {});
    api.notifications().then((r) => { if (alive) setNotifications(r.notifications); }).catch(() => {});
    void getBridge().request<{ mm_url?: string }>('/mm/session').then((s) => { if (alive && s?.mm_url) setMmUrl(s.mm_url); }).catch(() => {});
    void getBridge().request<{ settings?: { auto_enrich_enabled?: boolean }; auto_enrich_enabled?: boolean }>('/settings/llm').then((s) => {
      if (alive) setAutoEnrichEnabled(Boolean(s?.settings?.auto_enrich_enabled ?? s?.auto_enrich_enabled));
    }).catch(() => {});
    return () => { alive = false; };
  }, [reloadKey]);

  useEffect(() => {
    const offA = getBridge().onEvent((event) => {
      if (event?.title || event?.body) setNotice(`${event.title ?? 'Событие'}: ${event.body ?? ''}`.trim());
      setReloadKey((key) => key + 1);
    });
    const w = window as unknown as { mostiq?: { onCoreEvent?: (cb: (p: unknown) => void) => () => void } };
    const offB = w.mostiq?.onCoreEvent?.((ev: unknown) => {
      const t = (ev as { type?: string })?.type;
      if (t === 'mm.session.updated' || t === 'mm.synced' || t === 'core.ready') { setError(null); setReloadKey((k) => k + 1); }
    });
    return () => { offA(); offB?.(); };
  }, []);

  const openSearch = useCallback(() => {
    setSidePanelOpen(true);
    setSideTab('search');
    searchInputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openSearch(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) { setSearchHits([]); setSearchLlmAnswer(null); setSearchLoading(false); return; }
    let alive = true;
    setSearchLoading(true);
    setSearchError(null);
    const timer = setTimeout(() => {
      const apiMap = api as unknown as ApiDynamic;
      const call = apiMap.search ? apiMap.search(trimmed, { llm: searchLlm }) : api.search(trimmed);
      call.then((res) => {
        if (!alive) return;
        const data = res as { hits?: SearchHitItem[]; llm_answer?: string; answer?: string };
        setSearchHits(data.hits ?? []);
        setSearchLlmAnswer(data.llm_answer ?? data.answer ?? null);
        setSearchError(null);
      }).catch((err) => { if (alive) setSearchError(String(err)); }).finally(() => { if (alive) setSearchLoading(false); });
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [searchQuery, searchLlm]);

  const savePassport = useCallback(async (patch: Record<string, unknown>) => {
    if (!selectedId) return;
    try { setPassport((await api.savePassport(selectedId, patch as never)) as ExtendedPassport); } catch (err) { setError(String(err)); }
  }, [selectedId]);

  const enrich = useCallback(async () => {
    if (!selectedId) return;
    setEnriching(true);
    try {
      const apiMap = api as unknown as ApiDynamic;
      const fn = apiMap.enrichThreadPassport ?? apiMap.enrich;
      const updated = (fn ? await fn(selectedId) : await api.enrich(selectedId)) as ExtendedPassport;
      setPassport((prev) => mergePassport(prev, updated));
      if (updated?.title) {
        setThreads((prev) => prev.map((t) => (t.id === selectedId ? { ...t, title: updated.title || t.title } : t)));
      }
      setError(null);
      setNotice(updated?.llm_model ? `Саммаризация обновлена (${updated.llm_model})` : 'Саммаризация треда обновлена');
    } catch (err) {
      setError(`Ошибка саммаризации (LLM): ${err instanceof Error ? err.message : String(err)} — проверьте Настройки → LLM (GigaGateway)`);
    } finally { setEnriching(false); }
  }, [selectedId]);

  const handleSelectHit = useCallback((hit: SearchHitItem) => {
    setVisitedIds((prev) => ({ ...prev, [hit.message_id]: true }));
    setSelectedId(hit.thread_id);
    setTargetMessageId(hit.message_id);
    setScrollNonce((n) => n + 1);
    setNavMode('inbox');
    const apiMap = api as unknown as ApiDynamic;
    const payload = { query: searchQuery.trim(), message_id: hit.message_id, thread_id: hit.thread_id };
    const bridge = getBridge() as unknown as { request?: (m: string, p: string, b?: unknown) => Promise<unknown> };
    const req = typeof apiMap.markSearchVisited === 'function' ? apiMap.markSearchVisited(payload) : bridge.request?.('POST', '/search/visited', payload);
    void req?.catch(() => {});
  }, [searchQuery]);

  const triage = useCallback(async (action: string) => {
    if (!selectedId) return;
    try { await api.triage(selectedId, action); setReloadKey((key) => key + 1); } catch (err) { setError(String(err)); }
  }, [selectedId]);

  const dismissNotification = useCallback(async (id: string) => {
    try { await api.notificationAction(id, 'dismiss'); setNotifications((prev) => prev.filter((i) => i.id !== id)); } catch (err) { setError(String(err)); }
  }, []);

  const loadMoreMessages = useCallback(async () => {
    if (!selectedId || !detail?.has_more_before || !detail?.oldest_seq || loadingMore) return;
    setLoadingMore(true);
    try {
      const older = await api.thread(selectedId, { limit: 200, beforeSeq: detail.oldest_seq });
      setDetail((prev) => {
        if (!prev || prev.id !== selectedId) return prev;
        const merged = [...older.messages, ...prev.messages];
        return { ...prev, messages: merged.length > 1500 ? merged.slice(0, 1500) : merged, has_more_before: older.has_more_before, oldest_seq: older.oldest_seq };
      });
    } catch (err) { setError(String(err)); } finally { setLoadingMore(false); }
  }, [selectedId, detail?.has_more_before, detail?.oldest_seq, loadingMore]);

  const channelKey = passport?.channel_id || passport?.channel_name || '';
  const channelCfg = channelKey ? channelOverrides[channelKey] : undefined;
  const selectedThread = threads.find((item) => item.id === selectedId);
  const threadStatus = detail?.triage_status ?? selectedThread?.triage_status;
  const lastIsMe = Boolean(detail?.last_is_me ?? selectedThread?.last_is_me);
  const canMarkReply = !lastIsMe && threadStatus !== 'no_reply_needed' && (threadStatus !== 'answered' || Boolean(detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason));
  const isAlert = Boolean(channelCfg?.is_alert ?? passport?.is_alert ?? /^(alert|inc)/i.test(passport?.channel_name ?? ''));
  const isMuted = Boolean((channelCfg && !channelCfg.notify_enabled) || passport?.is_muted || (selectedThread as { muted?: boolean } | undefined)?.muted);
  const meName = meUser || (status as (CoreStatus & { me?: { username?: string } }) | null)?.me?.username || 'me';

  return (
    <div className="app">
      <TopBar
        status={status} meName={meName} sidePanelOpen={sidePanelOpen} mmUrl={mmUrl}
        theme={theme} themeStatusText={themeStatusText} onThemeChange={(t) => void setTheme(t)}
        onConnectMm={() => { setSidePanelOpen(true); setSideTab('settings'); }}
        onToggleSidePanel={() => setSidePanelOpen((v) => !v)}
      />
      <Tabs
        value={tab} navMode={navMode}
        onChange={(nextTab) => { setTab(nextTab); setNavMode('inbox'); }}
        onToggleChannels={() => setNavMode((m) => (m === 'inbox' ? 'channels' : 'inbox'))}
        searchQuery={searchQuery} searchLlm={searchLlm}
        onSearchQueryChange={(val) => { setSearchQuery(val); if (val.trim().length >= 2) { setSidePanelOpen(true); setSideTab('search'); } }}
        onSearchLlmChange={setSearchLlm} onOpenSearch={openSearch} searchInputRef={searchInputRef}
      />
      <NotificationStack
        notice={notice} error={error} notifications={notifications}
        onDismissNotice={() => setNotice(null)} onDismissError={() => setError(null)}
        onRetry={() => setReloadKey((k) => k + 1)} onDismiss={dismissNotification}
      />
      <div className={sidePanelOpen ? 'layout workspace-grid' : 'layout'}>
        {navMode === 'channels'
          ? <ChannelBrowser selectedThreadId={selectedId} onSelectThread={(id) => { setTargetMessageId(null); setSelectedId(id); }} />
          : <ThreadList threads={threads} selectedId={selectedId} onSelect={(id) => { setTargetMessageId(null); setSelectedId(id); }} />}
        <main className="thread-pane">
          <StickyPassport passport={passport} isAlert={isAlert} isMuted={isMuted} enriching={enriching} onSummarize={enrich} onOpenPassport={() => { setSidePanelOpen(true); setSideTab('passport'); }} />
          {selectedId && <TriageBar threadId={selectedId} mmUrl={mmUrl} status={threadStatus} pinned={selectedThread?.pinned} lastIsMe={lastIsMe} needsReplyReason={detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason} postsCount={detail?.total_posts} onTriage={triage} />}
          <MessageFeed messages={detail?.messages ?? []} threadId={selectedId} highlightMessageId={targetMessageId} scrollNonce={scrollNonce} totalPosts={detail?.total_posts} hasMoreBefore={detail?.has_more_before} loadingMore={loadingMore} canMarkReply={canMarkReply} onMarkAnswered={() => triage('answered')} onMarkNoReply={() => triage('no_reply_needed')} onLoadMore={loadMoreMessages} />
          {selectedId && <DraftComposer threadId={selectedId} mmUrl={mmUrl} />}
        </main>
        {sidePanelOpen && (
          <SidePanel
            activeTab={sideTab} onTabChange={setSideTab} searchQuery={searchQuery} searchLlm={searchLlm}
            searchHits={searchHits} searchLlmAnswer={searchLlmAnswer} visitedIds={visitedIds}
            searchLoading={searchLoading} searchError={searchError} focusSignal={focusSignal}
            onSearchQueryChange={setSearchQuery} onSearchLlmChange={setSearchLlm} onSelectHit={handleSelectHit}
            passport={passport} enriching={enriching} onSavePassport={savePassport} onEnrichPassport={enrich}
            threadId={selectedId} theme={theme} themeStatusText={themeStatusText} onThemeChange={(t) => void setTheme(t)}
            onChannelUpdated={(cfg) => { const key = cfg.channel_id || cfg.channel_name; if (key) setChannelOverrides((prev) => ({ ...prev, [key]: cfg })); }}
          />
        )}
      </div>
    </div>
  );
}
