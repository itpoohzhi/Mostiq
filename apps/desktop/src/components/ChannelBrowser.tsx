import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { markChannelViewed, api, type ChannelCategory, type ChannelSummary, type ThreadSummary } from '../api';
import { getBridge } from '../api/client';
import { useDraftIndex } from '../hooks/useDraftIndex';
import { useRailFilter } from '../hooks/useRailFilter';
import { getActiveTeamIdSnapshot, subscribeActiveTeam } from '../lib/activeTeam';
import { filterChannelTree, filterThreadsList } from '../lib/railFilter';
import { clearThreadUnreadInList } from '../lib/threadView';
import { forgetChannelView, markChannelViewedOnce } from '../api/readState';
import { useReadStateEvents } from '../hooks/useMarkViewed';
import { formatChannelName } from './nav/ChannelRows';
import { ChannelBrowserStates } from './nav/ChannelBrowserStates';
import { ChannelCrumbHeader } from './nav/ChannelCrumbHeader';
import { ChannelSyncBanner } from './nav/ChannelSyncBanner';
import { deriveChannelSyncState } from './nav/channelSyncState';
import { useTeamChannelSync } from './nav/useTeamChannelSync';
import ChannelTree from './nav/ChannelTree';
import { RailSearchField } from './nav/RailSearchField';
import { TopicListSection } from './nav/TopicListSection';

export interface ChannelBrowserProps {
  selectedThreadId: string | null;
  onSelectThread: (id: string) => void;
  onSelectChannel?: (channel: ChannelSummary) => void;
  mmUrl?: string; onReload?: () => void;
  renderChannelMenu?: (channel: ChannelSummary) => ReactNode; renderTopicMenu?: (topic: ThreadSummary) => ReactNode;
  onNotice?: (message: string) => void; onShowTechDetails?: (channel: ChannelSummary) => void;
  openDmRequest?: { channelId: string; nonce: number } | null;
  /** Внешний счётчик перезагрузки (useThreadSession.reloadKey): бейджи обновляются без «бумеранга». */
  reloadKey?: number;
}

const COLLAPSE_STORAGE_KEY = 'mostiq_collapsed_categories_v1';
const readCollapsed = (): Record<string, boolean> => {
  try { const raw = window.localStorage.getItem(COLLAPSE_STORAGE_KEY); return raw ? (JSON.parse(raw) as Record<string, boolean>) : {}; } catch { return {}; }
};

function useChannelBrowserData(activeChannel: ChannelSummary | null, activeTeamId: string, reloadNonce: number) {
  const [channels, setChannels] = useState<ChannelSummary[]>([]); const [channelsLoaded, setChannelsLoaded] = useState(false);
  const [categories, setCategories] = useState<ChannelCategory[]>([]);
  const [topicsState, setTopicsState] = useState<{ channelId: string | null; items: ThreadSummary[] }>({ channelId: null, items: [] });
  const [loading, setLoading] = useState(false); const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (reloadNonce === 0) setLoading(true);
    api.channels(activeTeamId ? { teamId: activeTeamId } : undefined)
      .then((res) => { if (alive) { setChannels(res.channels); setCategories(res.categories ?? []); setChannelsLoaded(true); setError(null); } })
      .catch((err) => { if (alive) { setChannelsLoaded(true); setError(String(err)); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [activeTeamId, reloadNonce]);

  useEffect(() => {
    if (!activeChannel) { setTopicsState({ channelId: null, items: [] }); return; }
    let alive = true;
    if (reloadNonce === 0) setLoading(true);
    api.channelThreads(activeChannel.id)
      .then((res) => { if (alive) { setTopicsState({ channelId: activeChannel.id, items: res.threads }); setError(null); } })
      .catch((err) => { if (alive) { setTopicsState({ channelId: activeChannel.id, items: [] }); setError(String(err)); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [activeChannel, reloadNonce]);

  const clearTopicUnread = useCallback((threadId: string) => {
    setTopicsState((prev) => ({ ...prev, items: clearThreadUnreadInList(prev.items, threadId) }));
  }, []);

  const topicsReady = Boolean(activeChannel && topicsState.channelId === activeChannel.id);
  const topics = topicsReady ? topicsState.items : [];
  return { channels, channelsLoaded, categories, topics, topicsReady, clearTopicUnread, loading, error };
}

export default function ChannelBrowser({ selectedThreadId, onSelectThread, onSelectChannel, mmUrl, renderChannelMenu, renderTopicMenu, onReload, onNotice, onShowTechDetails, openDmRequest, reloadKey = 0 }: ChannelBrowserProps) {
  const activeTeamId = useSyncExternalStore(subscribeActiveTeam, getActiveTeamIdSnapshot, () => '');
  const [activeChannel, setActiveChannel] = useState<ChannelSummary | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>(readCollapsed);
  const draftIds = useDraftIndex();
  const filter = useRailFilter();
  const { channels, channelsLoaded, categories, topics, topicsReady, clearTopicUnread, loading, error } = useChannelBrowserData(activeChannel, activeTeamId, reloadNonce);
  const handleRowReload = useCallback(() => { setReloadNonce((n) => n + 1); onReload?.(); }, [onReload]);
  useReadStateEvents(useCallback(() => setReloadNonce((n) => n + 1), [])); // SSE channels/threads.updated → свежие бейджи
  useEffect(() => {
    const bridge = getBridge();
    if (typeof bridge?.onEvent !== 'function') return undefined;
    return bridge.onEvent((ev) => {
      if ((ev as { type?: string } | null)?.type === 'pins.changed') setReloadNonce((n) => n + 1);
    });
  }, []);
  useEffect(() => { if (reloadKey > 0) setReloadNonce((n) => n + 1); }, [reloadKey]);
  const channelSyncState = deriveChannelSyncState({ activeTeamId, channels, channelsLoaded, error });
  const sync = useTeamChannelSync({ activeTeamId, state: channelSyncState, onReloadChannels: handleRowReload });
  const bannerSyncState = deriveChannelSyncState({ activeTeamId, channels, channelsLoaded, error, truncated: sync.truncated, teamSynced: sync.teamSynced });
  const handledDmNonceRef = useRef<number | null>(null); const pendingDmChannelRef = useRef<string | null>(null);

  useEffect(() => { setActiveChannel(null); filter.clear(); }, [activeTeamId]);

  useEffect(() => {
    if (!openDmRequest || handledDmNonceRef.current === openDmRequest.nonce) return;
    if (!channelsLoaded && channels.length === 0) return;
    handledDmNonceRef.current = openDmRequest.nonce;
    const dm = channels.find((c) => c.id === openDmRequest.channelId);
    if (dm) { pendingDmChannelRef.current = dm.id; setActiveChannel(dm); filter.clear(); }
    else onNotice?.('Локальный ЛС-канал не синхронизирован');
  }, [openDmRequest, channels, channelsLoaded, onNotice]);

  useEffect(() => {
    const targetId = pendingDmChannelRef.current;
    if (!targetId || !topicsReady || activeChannel?.id !== targetId) return;
    pendingDmChannelRef.current = null;
    if (topics.length > 0) onSelectThread(topics[0].id);
  }, [activeChannel, topics, topicsReady, openDmRequest, onSelectThread]);

  const toggleCategory = useCallback((catId: string) => {
    setCollapsedMap((prev) => {
      const cat = categories.find((c) => c.id === catId);
      const next = { ...prev, [catId]: !(catId in prev ? prev[catId] : Boolean(cat?.collapsed)) };
      try { window.localStorage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, [categories]);

  const filteredTree = useMemo(() => filterChannelTree(channels, categories, filter.query), [channels, categories, filter.query]);
  const effectiveCollapsed = useMemo(() => {
    if (filteredTree.derivedExpandedIds.size === 0) return collapsedMap;
    const next = { ...collapsedMap };
    for (const cid of filteredTree.derivedExpandedIds) next[cid] = false;
    return next;
  }, [collapsedMap, filteredTree.derivedExpandedIds]);
  const filteredTopics = useMemo(() => filterThreadsList(topics, filter.query), [topics, filter.query]);

  const selectChannel = (ch: ChannelSummary) => { filter.clear(); setActiveChannel(ch); onSelectChannel?.(ch); void markChannelViewedOnce(ch.id).then(handleRowReload).catch(() => undefined); };
  const goBack = () => { if (activeChannel) { forgetChannelView(activeChannel.id); void markChannelViewed(activeChannel.id).then(handleRowReload).catch(() => undefined); } filter.clear(); setActiveChannel(null); };
  const selectTopic = (id: string) => { clearTopicUnread(id); onSelectThread(id); };

  return (
    <aside className="thread-list" aria-label="Каналы и топики" data-testid="channel-browser"
      onKeyDown={(e) => { if (e.key === 'Escape' && activeChannel && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); goBack(); } }}>
      {activeChannel && <ChannelCrumbHeader channelTitle={formatChannelName(activeChannel)} isDm={activeChannel.type === 'D'} onBack={goBack} />}
      <RailSearchField
        query={filter.query}
        placeholder={activeChannel ? 'Фильтр топиков…' : 'Фильтр каналов…'}
        ariaLabel={activeChannel ? 'Фильтр топиков канала' : 'Фильтр каналов и категорий'}
        matchedCount={activeChannel ? filteredTopics.length : filteredTree.channels.length}
        totalCount={activeChannel ? topics.length : channels.length}
        onChange={filter.setQuery}
        onClear={filter.clear}
        onKeyDown={filter.onKeyDown}
      />
      {!activeChannel && (
        <ChannelSyncBanner state={bannerSyncState} count={channels.length} total={Math.max(channels.length, sync.total ?? 0)}
          syncing={sync.syncing} error={sync.syncError} onSync={sync.triggerSync} />
      )}
      <ChannelBrowserStates error={error} loading={loading} hasActiveChannel={Boolean(activeChannel)} channelsCount={filteredTree.channels.length} topicsCount={filteredTopics.length} filterQuery={filter.query} />
      {!activeChannel && filteredTree.channels.length > 0 && (
        <ChannelTree channels={filteredTree.channels} categories={filteredTree.categories} collapsedMap={effectiveCollapsed} draftIds={draftIds} mmUrl={mmUrl}
          onToggleCategory={toggleCategory} onSelectChannel={selectChannel} renderChannelMenu={renderChannelMenu} onReload={handleRowReload} onNotice={onNotice} onShowTechDetails={onShowTechDetails} />
      )}
      {activeChannel && <TopicListSection topics={filteredTopics} selectedThreadId={selectedThreadId} onSelectThread={selectTopic} renderTopicMenu={renderTopicMenu} />}
    </aside>
  );
}
