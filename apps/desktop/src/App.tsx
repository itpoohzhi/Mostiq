import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBridge, type ChannelSummary, type DirectoryUser, type MentionInteraction, type ThreadSummary } from './api';
import CenterWorkspace from './components/CenterWorkspace';
import { ChannelBrowser, Tabs, ThreadList } from './components/Navigation';
import NotificationStack from './components/NotificationStack';
import SidePanel from './components/SidePanel';
import TopBar from './components/TopBar';
import WorkspaceShell from './components/WorkspaceShell';
import { DotMenu } from './components/menu/DotMenu';
import { TechDetailsModal, type TechDetailsTarget } from './components/menu/TechDetailsModal';
import { UNDO_WINDOW_MS, type UndoNotice, type UndoNoticeFn } from './components/menu/menuActions';
import { buildThreadMenuItems } from './components/menu/threadMenuItems';
import type { ChannelSettings } from './components/SettingsPanel';
import { useLlmAvailability } from './hooks/useLlmAvailability';
import { useCrossLinkNav } from './hooks/useCrossLinkNav';
import { useQuoteBridge } from './hooks/useQuoteBridge';
import { useThreadSession } from './hooks/useThreadSession';
import { useUiSettings } from './hooks/useUiSettings';
import { useUsersDirectory } from './hooks/useUsersDirectory';
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout';
import { ReactionsContext, useReactions } from './components/feed/useReactions';
import { normalizeTheme } from './theme';

const UNDO_TOAST_STYLE = { position: 'fixed', right: 'var(--space-4)', bottom: 'var(--space-4)', zIndex: 'var(--z-menu)' } as const;
const RAIL_STACK_STYLE = { display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, height: '100%' } as const;
const CRT_BAR_STYLE = { flexShrink: 0, padding: 'var(--space-2)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' } as const;
function syncDraftInput(threadId: string): void {
  if (typeof document === 'undefined' || typeof HTMLTextAreaElement === 'undefined') return;
  const el = document.querySelector<HTMLTextAreaElement>('[data-testid="draft-composer-input"]');
  if (!el || el.disabled) return;
  try {
    const val = window.localStorage?.getItem(`mostiq_draft_${threadId}`) ?? '';
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (val && el.value !== val) { if (setter) setter.call(el, val); else el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); }
    el.focus();
  } catch { /* ignore */ }
}
export default function App() {
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const [drawerLeftOpen, setDrawerLeftOpen] = useState(false);
  const [channelOverrides, setChannelOverrides] = useState<Record<string, ChannelSettings>>({});
  const [undoToast, setUndoToast] = useState<UndoNotice | null>(null);
  const [techDetails, setTechDetails] = useState<TechDetailsTarget | null>(null);
  const [dmRequest, setDmRequest] = useState<{ channelId: string; nonce: number } | null>(null);
  const [selectedChannel, setSelectedChannel] = useState<ChannelSummary | null>(null);
  const [mmConnected, setMmConnected] = useState(true);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const session = useThreadSession();
  const coreReady = session.status?.state === 'ready';
  const llm = useLlmAvailability({ coreReady });
  const uiSettings = useUiSettings(coreReady);
  const ws = useWorkspaceLayout(workspaceRef, coreReady);
  const directory = useUsersDirectory({ enabled: coreReady, reloadKey: session.reloadKey });
  const activeTheme = normalizeTheme(uiSettings.theme);
  const openPassport = useCallback(() => ws.setActiveRightTab('passport'), [ws.setActiveRightTab]), openSettings = useCallback(() => ws.setActiveRightTab('settings'), [ws.setActiveRightTab]);
  const closeTechDetails = useCallback(() => setTechDetails(null), []), showThreadTech = useCallback((t: ThreadSummary) => setTechDetails({ kind: 'thread', id: t.id, title: t.title }), []), showChannelTech = useCallback((c: ChannelSummary) => setTechDetails({ kind: 'channel', id: c.id, title: c.display_name || c.name }), []);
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
  useQuoteBridge({ onNotice: handleNotice, onExternalNavigate: () => { setSelectedChannel(null); setDrawerLeftOpen(false); } });
  const reactions = useReactions(handleNotice);
  const handleSelectThread = useCallback((id: string, targetMsgId?: string) => { setSelectedChannel(null); session.selectThread(id, targetMsgId); setDrawerLeftOpen(false); }, [session.selectThread]);
  const handleSent = useCallback(() => { handleNotice('Сообщение отправлено в Mattermost'); session.reload(); }, [handleNotice, session.reload]);
  const searchMention = useCallback((user: DirectoryUser) => { session.openSearch(); session.setSearchQuery(`@${user.username}`); setDrawerLeftOpen(false); }, [session.openSearch, session.setSearchQuery]);
  const openChannelsNav = useCallback(() => { session.setNavMode('channels'); }, [session.setNavMode]);
  const openSearchQuery = useCallback((q: string) => { setSelectedChannel(null); session.openSearch(); session.setSearchQuery(q); setDrawerLeftOpen(false); }, [session.openSearch, session.setSearchQuery]);
  const crossNav = useCrossLinkNav({ coreReady, reloadKey: session.reloadKey, onSelectThread: handleSelectThread, onSelectChannel: setSelectedChannel, onOpenChannelsNav: openChannelsNav, onOpenSearch: openSearchQuery, onNotice: handleNotice });
  const openDm = useCallback((user: DirectoryUser) => {
    if (!user.dm_channel_id) return;
    session.setNavMode('channels'); setDrawerLeftOpen(true);
    setDmRequest((p) => ({ channelId: user.dm_channel_id as string, nonce: (p?.nonce ?? 0) + 1 }));
  }, [session.setNavMode]);
  const mentionContext = useMemo<MentionInteraction>(() => ({ users: directory.users, channels: crossNav.channels, resolveUsers: directory.resolve, onSearchMention: searchMention, onOpenDm: openDm, onOpenChannel: crossNav.openChannel, onOpenPostLink: crossNav.openPostLink }), [directory.users, crossNav.channels, directory.resolve, searchMention, openDm, crossNav.openChannel, crossNav.openPostLink]);
  const leftRail = session.navMode === 'channels' ? (
    <ChannelBrowser selectedThreadId={selectedId} onSelectThread={handleSelectThread} onSelectChannel={setSelectedChannel} mmUrl={session.mmUrl} onReload={session.reload} onNotice={handleNotice} onShowTechDetails={showChannelTech} openDmRequest={dmRequest}
      renderTopicMenu={(topic) => (
        <DotMenu items={buildThreadMenuItems({ threadId: topic.id, mmUrl: session.mmUrl, postId: topic.id, pinned: topic.pinned, status: topic.triage_status ?? topic.status, llmAvailable: llm.llmAvailable, llmStatusReason: llm.llmStatusReason, onReload: session.reload, onNotice: handleNotice, onUndoNotice: showUndoToast, onShowTechDetails: (id) => setTechDetails({ kind: 'thread', id, title: topic.title }) })} label="Действия с топиком" rowKey={`topic-${topic.id}`} testId={`topic-dot-menu-${topic.id}`} menuTestId={`topic-dot-menu-surface-${topic.id}`} />
      )} />
  ) : (
    <div className="rail-stack" style={RAIL_STACK_STYLE}>
      {session.tab === 'threads' && <div className="feed-load-more" data-testid="crt-toolbar" style={CRT_BAR_STYLE}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-1)' }}>
          <span className="muted-text" data-testid="crt-status">{session.crtStatusText}</span>
          <DotMenu items={[{ id: 'crt-refresh', label: session.crtRefreshing ? 'Обновление…' : 'Обновить CRT', disabled: session.crtRefreshing, onSelect: () => void session.refreshCrt() }]} label="Действия тредов" testId="threads-menu" menuTestId="threads-menu-surface" />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
          <button type="button" className="btn-secondary" data-testid="threads-mode-toggle" onClick={session.toggleThreadsMode}>{session.threadsMode === 'crt' ? 'Все локальные треды (не MM CRT)' : 'MM CRT треды'}</button>
        </div>
      </div>}
      <ThreadList threads={session.threads} selectedId={selectedId} onSelect={handleSelectThread} onShowTechDetails={showThreadTech} />
      {session.tab === 'threads' && (session.crtHasMore || session.crtTotal != null) && <div className="feed-load-more" style={{ flexShrink: 0, padding: 'var(--space-2)' }}>
        {session.crtHasMore && <button type="button" data-testid="threads-load-more-btn" disabled={session.threadsLoadingMore} onClick={() => void session.loadMoreThreads()}>{session.threadsLoadingMore ? 'Загрузка…' : 'Загрузить ещё треды'}</button>}
        {session.crtTotal != null && <p className="muted-text" data-testid="threads-total" style={{ margin: 0 }}>{`Загружено ${session.threads.length} из ${session.crtTotal}`}</p>}
      </div>}
    </div>
  );
  const centerPane = (
    <CenterWorkspace mode={session.navMode === 'search' ? 'search' : 'thread'} cameFromSearch={session.cameFromSearch} onReturnToSearch={session.returnToSearch}
      searchQuery={session.searchQuery} searchLlm={session.searchLlm} searchFastMode={session.searchFastMode} searchLatencyMs={session.searchLatencyMs} searchHits={session.searchHits} searchLlmAnswer={session.searchLlmAnswer} visitedIds={session.visitedIds} searchLoading={session.searchLoading}
      searchError={session.searchError} searchFocusSignal={session.searchFocusSignal} searchInputRef={session.searchInputRef} onSearchQueryChange={session.setSearchQuery} onSearchLlmChange={session.setSearchLlm} onSelectHit={session.handleSelectHit}
      selectedId={selectedId} selectedChannel={session.navMode === 'channels' ? selectedChannel : null} onSelectThread={handleSelectThread} onOpenChannel={crossNav.openChannel} selectedThread={selectedThread} detail={detail} passport={passport} isAlert={isAlert} isMuted={isMuted} enriching={session.enriching} rightPanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} channelKey={channelKey}
      channelNotifyEnabled={channelCfg ? channelCfg.notify_enabled : !isMuted} meUserId={meUserId} mentionContext={mentionContext} targetMessageId={session.targetMessageId} scrollNonce={session.scrollNonce} loadingMore={session.loadingMore}
      canMarkReply={session.canMarkReply} threadStatus={session.threadStatus} lastIsMe={session.lastIsMe} onSummarize={session.enrich} onOpenPassport={openPassport} onSavePassport={session.savePassport} onExplain={openSettings}
      onTriage={session.triage} onLoadMore={session.loadMoreMessages} onLoadAfter={session.loadAfterMessages} onReload={session.reload} onNotice={handleNotice} onUndoNotice={showUndoToast} onConnectMm={openSettings}
      llmAvailable={llm.llmAvailable} llmStatusReason={llm.llmStatusReason} mmConnected={mmConnected} onSent={handleSent} />
  );
  const rightPane = (
    <SidePanel activeTab={ws.activeRightTab} onTabChange={ws.setActiveRightTab} passport={passport} enriching={session.enriching}
      coreReady={coreReady} llmAvailable={llm.llmAvailable} llmStatusReason={llm.llmStatusReason}
      onSavePassport={session.savePassport} onEnrichPassport={session.enrich} onNotice={handleNotice} onOpenThread={session.selectThread} threadId={selectedId}
      theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} uiSettings={uiSettings} mentionContext={mentionContext}
      onChannelUpdated={(cfg) => setChannelOverrides((p) => ({ ...p, ...(cfg.channel_id ? { [cfg.channel_id]: cfg } : {}), ...(cfg.channel_name ? { [cfg.channel_name]: cfg } : {}) }))} />
  );
  return (
    <ReactionsContext.Provider value={reactions}>
    <div className="app">
      <TopBar status={session.status} meName={session.meName} sidePanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} onConnectMm={openSettings} onToggleSidePanel={() => ws.setRightPanelOpen(!ws.rightPanelOpen)} />
      <Tabs value={session.tab} navMode={session.navMode} onChange={(nextTab) => { setSelectedChannel(null); session.setTab(nextTab); session.setNavMode('inbox'); if (ws.layout.drawer) setDrawerLeftOpen(true); }} onToggleChannels={() => { session.setNavMode((m) => (m === 'channels' ? 'inbox' : 'channels')); if (ws.layout.drawer) setDrawerLeftOpen(true); }} onOpenSearch={() => { setSelectedChannel(null); session.openSearch(); setDrawerLeftOpen(false); }} />
      <NotificationStack notice={session.notice} error={session.error} notifications={session.notifications} onDismissNotice={() => session.setNotice(null)} onDismissError={() => session.setError(null)} onRetry={session.reload} onDismiss={session.dismissNotification} />
      <WorkspaceShell containerRef={workspaceRef} layout={ws.layout} leftWidth={ws.leftWidth} rightWidth={ws.rightWidth} rightPanelOpen={ws.rightPanelOpen} drawerLeftOpen={drawerLeftOpen} draggingSide={ws.draggingSide} onStartDrag={ws.startDrag} onStep={ws.stepResize} onReset={ws.resetWidth} onCloseDrawers={() => setDrawerLeftOpen(false)} leftRail={leftRail} center={centerPane} rightPane={rightPane} />
      {undoToast && <div className="toast" role="status" data-testid="undo-toast" style={UNDO_TOAST_STYLE}><span className="toast__body">{undoToast.message}</span><button type="button" className="btn-secondary" data-testid="undo-toast-btn" onClick={handleUndo}>Отменить</button><button type="button" className="toast__dismiss" aria-label="Скрыть уведомление" onClick={clearUndo}>✕</button></div>}
      <TechDetailsModal target={techDetails} onClose={closeTechDetails} onNotice={handleNotice} />
    </div>
    </ReactionsContext.Provider>
  );
}
