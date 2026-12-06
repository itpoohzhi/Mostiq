import TodoList from './components/nav/TodoList';
import UpdateBanner from './components/UpdateBanner';
import SettingsModal from './components/settings/SettingsModal';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, getBridge, type ChannelSummary, type DirectoryUser, type MentionInteraction, type ThreadSummary } from './api';
import LlmTokenModal, { LlmTokenContext } from './components/settings/LlmTokenModal';
import CenterWorkspace from './components/CenterWorkspace';
import type { ComposerReplyTarget } from './components/ComposerShell';
import { ChannelBrowser, Tabs, ThreadList } from './components/Navigation';
import NotificationStack from './components/NotificationStack';
import SidePanel from './components/SidePanel';
import TopBar from './components/TopBar';
import { UndoToast } from './components/UndoToast';
import WorkspaceShell from './components/WorkspaceShell';
import { DotMenu } from './components/menu/DotMenu';
import { TechDetailsModal, type TechDetailsTarget } from './components/menu/TechDetailsModal';
import { UNDO_WINDOW_MS, type UndoNotice, type UndoNoticeFn } from './components/menu/menuActions';
import { buildThreadMenuItems } from './components/menu/threadMenuItems';
import type { ChannelSettings } from './components/SettingsPanel';
import { CrtToolbar } from './components/nav/CrtToolbar';
import { RailSearchField } from './components/nav/RailSearchField';
import { ReactionsContext, useReactions } from './components/feed/useReactions';
import { useAppHotkeys } from './hooks/useAppHotkeys';
import { useCrossLinkNav } from './hooks/useCrossLinkNav';
import { useLlmAvailability } from './hooks/useLlmAvailability';
import { useQuoteBridge } from './hooks/useQuoteBridge';
import { useRailFilter } from './hooks/useRailFilter';
import { useThreadSession } from './hooks/useThreadSession';
import { useUiSettings } from './hooks/useUiSettings';
import { useUsersDirectory } from './hooks/useUsersDirectory';
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout';
import { filterThreadsList } from './lib/railFilter';
import { syncDraftInput } from './lib/syncDraftInput';
import { normalizeTheme } from './theme';

const RAIL_STACK_STYLE = { display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, height: '100%' } as const;

export default function App() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] = useState<'custom-menus' | null>(null);
  useEffect(() => window.mostiqDesktop?.onOpenCustomMenus?.(() => {
    setSettingsInitialSection('custom-menus'); setSettingsOpen(true);
  }), []);
  const [llmModalOpen, setLlmModalOpen] = useState(false);
  const openLlmModal = useCallback(() => setLlmModalOpen(true), []);
  const closeLlmModal = useCallback(() => { setLlmModalOpen(false); sessionStorage.setItem('mostiq_llm_modal_dismissed', '1'); }, []);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const [drawerLeftOpen, setDrawerLeftOpen] = useState(false);
  const [channelOverrides, setChannelOverrides] = useState<Record<string, ChannelSettings>>({});
  const [undoToast, setUndoToast] = useState<UndoNotice | null>(null);
  const [techDetails, setTechDetails] = useState<TechDetailsTarget | null>(null);
  const [dmRequest, setDmRequest] = useState<{ channelId: string; nonce: number } | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<ChannelSummary | null>(null);
  const [channelFocusPostId, setChannelFocusPostId] = useState<string | undefined>(undefined);
  const [pendingReplyTarget, setPendingReplyTarget] = useState<ComposerReplyTarget | null>(null);
  const [mmConnected, setMmConnected] = useState(true);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastChannelNavRef = useRef<(channelId: string, postId?: string | null) => void>(() => {});
  const clearChannelSelection = useCallback(() => { setSelectedChannel(null); setChannelFocusPostId(undefined); setDrawerLeftOpen(false); }, []);
  const session = useThreadSession(undefined, {
    onNavigateChannel: (channelId, postId) => toastChannelNavRef.current(channelId, postId),
    onExternalNavigateThread: clearChannelSelection,
  });
  const [lastRailKind, setLastRailKind] = useState<'channels' | 'inbox'>('inbox');
  useEffect(() => {
    if (session.navMode === 'channels') setLastRailKind('channels');
    else if (session.navMode === 'inbox') setLastRailKind('inbox');
  }, [session.navMode]);
  const railFilter = useRailFilter();
  const coreReady = session.status?.state === 'ready';
  const llm = useLlmAvailability({ coreReady });
  useEffect(() => { if (!llm.loading && llm.llmStatusReason === 'LLM_TOKEN_MISSING' && !sessionStorage.getItem('mostiq_llm_modal_dismissed')) setLlmModalOpen(true); }, [llm.loading, llm.llmStatusReason]);
  const uiSettings = useUiSettings(coreReady);
  const ws = useWorkspaceLayout(workspaceRef, coreReady);
  const directory = useUsersDirectory({ enabled: coreReady, reloadKey: session.reloadKey });
  const activeTheme = normalizeTheme(uiSettings.theme);
  const openPassport = useCallback(() => { ws.setRightPanelOpen(true); ws.setActiveRightTab('passport'); }, [ws.setRightPanelOpen, ws.setActiveRightTab]);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const toggleRightPanel = useCallback(() => ws.setRightPanelOpen(!ws.rightPanelOpen), [ws.rightPanelOpen, ws.setRightPanelOpen]);
  useAppHotkeys({ onOpenSettings: openSettings, onToggleRightPanel: toggleRightPanel });
  const closeTechDetails = useCallback(() => setTechDetails(null), []);
  const showThreadTech = useCallback((t: ThreadSummary) => setTechDetails({ kind: 'thread', id: t.id, title: t.title }), []);
  const showChannelTech = useCallback((c: ChannelSummary) => setTechDetails({ kind: 'channel', id: c.id, title: c.display_name || c.name }), []);
  const showUndoToast = useCallback<UndoNoticeFn>((item) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast(item);
    undoTimerRef.current = setTimeout(() => setUndoToast(null), Math.max(item.durationMs, UNDO_WINDOW_MS));
  }, []);
  useEffect(() => () => { if (undoTimerRef.current) clearTimeout(undoTimerRef.current); }, []);
  useEffect(() => {
    if (!coreReady) return;
    let alive = true;
    void getBridge().request<{ has_session?: boolean }>('/mm/session').then((r) => { if (alive && typeof r?.has_session === 'boolean') setMmConnected(r.has_session); }).catch(() => {});
    return () => { alive = false; };
  }, [coreReady, session.reloadKey]);
  const clearUndo = () => { if (undoTimerRef.current) clearTimeout(undoTimerRef.current); setUndoToast(null); };
  const handleUndo = () => { const fn = undoToast?.onUndo; clearUndo(); fn?.(); };
  const { passport, selectedThread, detail, selectedId } = session;
  const channelKey = passport?.channel_id || passport?.channel_name || '';
  const channelCfg = channelOverrides[passport?.channel_id ?? ''] ?? channelOverrides[passport?.channel_name ?? ''];
  const isAlert = Boolean(channelCfg?.is_alert ?? passport?.is_alert ?? /^(alert|inc)/i.test(passport?.channel_name ?? ''));
  const isMuted = Boolean((channelCfg && !channelCfg.notify_enabled) || passport?.is_muted || (selectedThread as { muted?: boolean } | undefined)?.muted);
  const meUserId = detail?.me_user_id ?? null;
  const handleNotice = useCallback((msg: string) => {
    session.setNotice(msg);
    if (msg === 'Цитата добавлена в локальный черновик' && selectedId) syncDraftInput(selectedId);
  }, [selectedId, session.setNotice]);
  useQuoteBridge({ onNotice: handleNotice, onExternalNavigate: clearChannelSelection });
  const reactions = useReactions(handleNotice);
  const handleSelectThread = useCallback((id: string, targetMsgId?: string) => { setSelectedChannel(null); setChannelFocusPostId(undefined); session.selectThread(id, targetMsgId); setDrawerLeftOpen(false); }, [session.selectThread]);
  const consumePendingReplyTarget = useCallback(() => setPendingReplyTarget(null), []);
  const handleReplyFromFeed = useCallback((target: ComposerReplyTarget, focusPostId: string) => { setPendingReplyTarget(target); handleSelectThread(target.threadId, focusPostId); }, [handleSelectThread]);
  const handleSent = useCallback(() => { handleNotice('Сообщение отправлено в Mattermost'); session.reload(); }, [handleNotice, session.reload]);
  const searchMention = useCallback((user: DirectoryUser) => { session.openSearch(); session.setSearchQuery(`@${user.username}`); setDrawerLeftOpen(false); }, [session.openSearch, session.setSearchQuery]);
  const openChannelsNav = useCallback(() => { session.setNavMode('channels'); }, [session.setNavMode]);
  const openSearchQuery = useCallback((q: string) => { setSelectedChannel(null); setChannelFocusPostId(undefined); session.openSearch(); session.setSearchQuery(q); setDrawerLeftOpen(false); }, [session.openSearch, session.setSearchQuery]);
  const crossNav = useCrossLinkNav({ coreReady, reloadKey: session.reloadKey, onSelectThread: handleSelectThread, onSelectChannel: setSelectedChannel, onOpenChannelsNav: openChannelsNav, onOpenSearch: openSearchQuery, onNotice: handleNotice });
  useEffect(() => {
    const open = (event: Event) => {
      const detail: unknown = (event as CustomEvent<unknown>).detail;
      if (!detail || typeof detail !== 'object') return;
      const target = detail as Record<string, unknown>;
      const postId = typeof target.postId === 'string' ? target.postId : undefined;
      if (typeof target.threadId === 'string' && target.threadId) handleSelectThread(target.threadId, postId);
      else if (typeof target.channelId === 'string' && target.channelId) {
        setChannelFocusPostId(postId);
        if (session.tab === 'todo' && session.navMode !== 'channels') {
          session.setNavMode('inbox');
          const channelId = target.channelId;
          const cached = crossNav.channels.find((ch) => ch.id === channelId);
          if (cached) setSelectedChannel(cached);
          else void api.channels().then((r) => setSelectedChannel(r.channels.find((ch) => ch.id === channelId) ?? null)).catch(() => {});
        } else crossNav.openChannel(target.channelId);
      }
    };
    window.addEventListener('mostiq:open-target', open);
    return () => window.removeEventListener('mostiq:open-target', open);
  }, [handleSelectThread, crossNav.openChannel, crossNav.channels, session.tab, session.navMode, session.setNavMode]);
  const handleSelectChannelManual = useCallback((ch: ChannelSummary | null) => {
    setChannelFocusPostId(undefined); setSelectedChannel(ch);
    if (ch && session.navMode !== 'channels') session.setNavMode('channels');
  }, [session.navMode, session.setNavMode]);
  const handleOpenChannelManual = useCallback((idOrSlug: string) => { setChannelFocusPostId(undefined); crossNav.openChannel(idOrSlug); }, [crossNav.openChannel]);
  const handleTagClick = useCallback((rawTag: string) => {
    const cleanTag = rawTag.trim().replace(/^#+/, '');
    if (!cleanTag) return;
    const needle = cleanTag.toLowerCase();
    const matched = crossNav.channels.find((ch) =>
      ch.id.toLowerCase() === needle || ch.name.toLowerCase() === needle || (ch.display_name ?? '').toLowerCase() === needle,
    );
    if (matched) { handleOpenChannelManual(matched.id); return; }
    openSearchQuery(cleanTag);
  }, [crossNav.channels, handleOpenChannelManual, openSearchQuery]);
  toastChannelNavRef.current = (channelId: string, postId?: string | null) => {
    if (postId) {
      void api.resolvePostContext(postId).then((ctx) => {
        if (ctx?.thread_id) { clearChannelSelection(); session.openPinnedThread(ctx.thread_id, ctx.post_id || postId); return; }
        setChannelFocusPostId(postId); crossNav.openChannel(channelId);
      }).catch(() => { setChannelFocusPostId(postId); crossNav.openChannel(channelId); });
      return;
    }
    setChannelFocusPostId(undefined); crossNav.openChannel(channelId);
  };
  const openDm = useCallback((user: DirectoryUser) => {
    if (!user.dm_channel_id) return;
    session.setNavMode('channels'); setDrawerLeftOpen(true);
    setDmRequest((p) => ({ channelId: user.dm_channel_id as string, nonce: (p?.nonce ?? 0) + 1 }));
  }, [session.setNavMode]);
  const mentionContext = useMemo<MentionInteraction>(() => ({ users: directory.users, channels: crossNav.channels, resolveUsers: directory.resolve, onSearchMention: searchMention, onOpenDm: openDm, onOpenChannel: handleOpenChannelManual, onOpenPostLink: crossNav.openPostLink }), [directory.users, crossNav.channels, directory.resolve, searchMention, openDm, handleOpenChannelManual, crossNav.openPostLink]);
  const filteredThreads = useMemo(() => filterThreadsList(session.threads, railFilter.query), [session.threads, railFilter.query]);
  const showChannelsRail = session.navMode === 'channels'
    || ((session.navMode === 'feed' || session.navMode === 'search') && lastRailKind === 'channels');
  const leftRail = showChannelsRail ? (
    <ChannelBrowser selectedThreadId={selectedId} onSelectThread={handleSelectThread} onSelectChannel={handleSelectChannelManual} mmUrl={session.mmUrl} onReload={session.reload} reloadKey={session.reloadKey} onNotice={handleNotice} onShowTechDetails={showChannelTech} openDmRequest={dmRequest}
      renderTopicMenu={(topic) => (
        <DotMenu items={buildThreadMenuItems({ threadId: topic.id, mmUrl: session.mmUrl, postId: topic.id, pinned: topic.pinned, status: topic.triage_status ?? topic.status, llmAvailable: llm.llmAvailable, llmStatusReason: llm.llmStatusReason, onReload: session.reload, onNotice: handleNotice, onUndoNotice: showUndoToast, onShowTechDetails: (id) => setTechDetails({ kind: 'thread', id, title: topic.title }) })} label="Действия с топиком" rowKey={`topic-${topic.id}`} testId={`topic-dot-menu-${topic.id}`} menuTestId={`topic-dot-menu-surface-${topic.id}`} />
      )} />
  ) : session.tab === 'todo' ? (
    <div className="rail-stack rail-pane" style={RAIL_STACK_STYLE}><TodoList /></div>
  ) : (
    <div className="rail-stack rail-pane" style={RAIL_STACK_STYLE}>
      {session.tab === 'threads' && <CrtToolbar statusText={session.crtStatusText} refreshing={session.crtRefreshing} threadsMode={session.threadsMode} threadFilters={{ value: session.crtTab, unreadCount: session.unreadThreadsCount, onChange: session.setCrtTab }} onRefresh={() => void session.refreshCrt()} onToggleMode={session.toggleThreadsMode} />}
      <RailSearchField query={railFilter.query} placeholder="Фильтр тредов…" ariaLabel="Фильтр тредов" matchedCount={filteredThreads.length} totalCount={session.threads.length} onChange={railFilter.setQuery} onClear={railFilter.clear} onKeyDown={railFilter.onKeyDown} />
      <ThreadList key={session.tab} threads={filteredThreads} selectedId={selectedId} onSelect={handleSelectThread} onShowTechDetails={showThreadTech} mmUrl={session.mmUrl} onReload={session.reload} onNotice={handleNotice} onUndoNotice={showUndoToast} emptyReason={railFilter.query ? 'query' : (session.tab === 'threads' ? session.crtTab : session.tab)} query={railFilter.query} onShowAll={() => session.setCrtTab('all')} onClearQuery={railFilter.clear} loading={session.threadsLoading} hasMore={session.tab === 'threads' && session.crtHasMore} loadingMore={session.threadsLoadingMore} onLoadMore={session.loadMoreThreads} totalCount={session.tab === 'threads' ? session.crtTotal : undefined} />

    </div>
  );
  const centerPane = (
    <CenterWorkspace mode={session.navMode === 'feed' ? 'feed' : session.navMode === 'search' ? 'search' : 'thread'} cameFromSearch={session.cameFromSearch} onReturnToSearch={session.returnToSearch}
      searchQuery={session.searchQuery} searchLlm={session.searchLlm} searchFastMode={session.searchFastMode} searchLatencyMs={session.searchLatencyMs} searchHits={session.searchHits} searchLlmAnswer={session.searchLlmAnswer} searchLlmInfo={session.searchLlmInfo} visitedIds={session.visitedIds} searchLoading={session.searchLoading}
      searchError={session.searchError} searchFocusSignal={session.searchFocusSignal} searchInputRef={session.searchInputRef} onSearchQueryChange={session.setSearchQuery} onSearchLlmChange={session.setSearchLlm} onSelectHit={session.handleSelectHit}
      llmPendingInput={session.llmPendingInput} onSubmitSearch={session.submitSearchNow} onCompositionChange={session.setComposing}
      selectedId={selectedId} selectedChannel={session.navMode === 'channels' || session.tab === 'todo' ? selectedChannel : null} channelFocusPostId={channelFocusPostId} onSelectThread={handleSelectThread} onOpenChannel={handleOpenChannelManual} selectedThread={selectedThread} detail={detail} passport={passport} isAlert={isAlert} isMuted={isMuted} enriching={session.enriching} rightPanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} channelKey={channelKey}
      channelNotifyEnabled={channelCfg ? channelCfg.notify_enabled : !isMuted} meUserId={meUserId} mentionContext={mentionContext} targetMessageId={session.targetMessageId} scrollNonce={session.scrollNonce} loadingMore={session.loadingMore}
      canMarkReply={session.canMarkReply} threadStatus={session.threadStatus} lastIsMe={session.lastIsMe} onSummarize={session.enrich} onOpenPassport={openPassport} onSavePassport={session.savePassport} onExplain={openSettings}
      onTriage={session.triage} onLoadMore={session.loadMoreMessages} onLoadAfter={session.loadAfterMessages} onReload={session.reload} onNotice={handleNotice} onUndoNotice={showUndoToast} onConnectMm={openSettings}
      llmAvailable={llm.llmAvailable} llmStatusReason={llm.llmStatusReason} mmConnected={mmConnected} onSent={handleSent}
      onReplyFromFeed={handleReplyFromFeed} pendingReplyTarget={pendingReplyTarget} onConsumePendingReplyTarget={consumePendingReplyTarget} />
  );
  const rightPane = (
    <SidePanel onOpenSettings={openSettings} activeTab={ws.activeRightTab} onTabChange={ws.setActiveRightTab} passport={passport} enriching={session.enriching}
      coreReady={coreReady} llmAvailable={llm.llmAvailable} llmStatusReason={llm.llmStatusReason}
      onSavePassport={session.savePassport} onEnrichPassport={session.enrich} onNotice={handleNotice} onOpenThread={session.selectThread} onTagClick={handleTagClick} threadId={selectedId}
      selectedChannel={selectedChannel} navMode={session.navMode} mmUrl={session.mmUrl}
      theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} uiSettings={uiSettings} mentionContext={mentionContext}
      onChannelUpdated={(cfg) => setChannelOverrides((p) => ({ ...p, ...(cfg.channel_id ? { [cfg.channel_id]: cfg } : {}), ...(cfg.channel_name ? { [cfg.channel_name]: cfg } : {}) }))} />
  );
  return (
    <LlmTokenContext.Provider value={openLlmModal}><ReactionsContext.Provider value={reactions}>
      <div className="app">
        <TopBar onOpenSettings={openSettings} llmAvailable={llm.llmAvailable} llmStatusReason={llm.llmStatusReason} status={session.status} meName={session.meName} sidePanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} reloadKey={session.reloadKey} />
        <Tabs onOpenFeed={() => { session.setNavMode('feed'); clearChannelSelection(); }} value={session.tab} navMode={session.navMode} onChange={(nextTab) => { setSelectedChannel(null); setChannelFocusPostId(undefined); railFilter.clear(); session.setTab(nextTab); session.setNavMode('inbox'); if (ws.layout.drawer) setDrawerLeftOpen(true); }} onToggleChannels={() => { if (session.navMode !== 'channels') { setSelectedChannel(null); setChannelFocusPostId(undefined); } session.setNavMode('channels'); if (ws.layout.drawer) setDrawerLeftOpen(true); }} onOpenSearch={() => { clearChannelSelection(); session.openSearch(); }} />
        <NotificationStack notice={session.notice} error={session.error} notifications={session.notifications} onDismissNotice={() => session.setNotice(null)} onDismissError={() => session.setError(null)} onRetry={session.reload} onDismiss={session.dismissNotification} />
        <WorkspaceShell containerRef={workspaceRef} layout={ws.layout} leftWidth={ws.leftWidth} rightWidth={ws.rightWidth} rightPanelOpen={ws.rightPanelOpen} drawerLeftOpen={drawerLeftOpen} draggingSide={ws.draggingSide} onStartDrag={ws.startDrag} onStep={ws.stepResize} onReset={ws.resetWidth} onCloseDrawers={() => setDrawerLeftOpen(false)} onToggleRightPanel={toggleRightPanel} hideLeftRail={false} leftRail={leftRail} center={centerPane} rightPane={rightPane} />
        <UpdateBanner />
        {undoToast && <UndoToast message={undoToast.message} onUndo={handleUndo} onDismiss={clearUndo} />}
        {llmModalOpen && <LlmTokenModal onClose={closeLlmModal} onSaved={() => llm.refresh(true)} />}
        <SettingsModal open={settingsOpen} initialSection={settingsInitialSection} onClose={() => { setSettingsOpen(false); setSettingsInitialSection(null); }} threadId={selectedId} channelId={passport?.channel_id ?? null} channelName={passport?.channel_name ?? ''} theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} uiSettings={uiSettings}
          onChannelUpdated={(cfg) => setChannelOverrides((p) => ({ ...p, ...(cfg.channel_id ? { [cfg.channel_id]: cfg } : {}), ...(cfg.channel_name ? { [cfg.channel_name]: cfg } : {}) }))} />
        <TechDetailsModal target={techDetails} onClose={closeTechDetails} onNotice={handleNotice} />
      </div>
    </ReactionsContext.Provider></LlmTokenContext.Provider>
  );
}
