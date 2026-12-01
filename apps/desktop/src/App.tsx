import { useCallback, useEffect, useRef, useState } from 'react';
import CenterWorkspace from './components/CenterWorkspace';
import { ChannelBrowser, Tabs, ThreadList } from './components/Navigation';
import NotificationStack from './components/NotificationStack';
import SidePanel from './components/SidePanel';
import TopBar from './components/TopBar';
import WorkspaceShell from './components/WorkspaceShell';
import { DotMenu } from './components/menu/DotMenu';
import { UNDO_WINDOW_MS, type UndoNotice, type UndoNoticeFn } from './components/menu/menuActions';
import { buildThreadMenuItems } from './components/menu/threadMenuItems';
import type { ChannelSettings } from './components/SettingsPanel';
import { useThreadSession } from './hooks/useThreadSession';
import { useUiSettings } from './hooks/useUiSettings';
import { useWorkspaceLayout } from './hooks/useWorkspaceLayout';
import { normalizeTheme } from './theme';

const UNDO_TOAST_STYLE = { position: 'fixed', right: 'var(--space-4)', bottom: 'var(--space-4)', zIndex: 'var(--z-menu)' } as const;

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
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const session = useThreadSession();
  const coreReady = session.status?.state === 'ready';
  const uiSettings = useUiSettings(coreReady);
  const ws = useWorkspaceLayout(workspaceRef, coreReady);
  const activeTheme = normalizeTheme(uiSettings.theme);
  const openPassport = useCallback(() => ws.setActiveRightTab('passport'), [ws.setActiveRightTab]);
  const openSettings = useCallback(() => ws.setActiveRightTab('settings'), [ws.setActiveRightTab]);
  const showUndoToast = useCallback<UndoNoticeFn>((item) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast(item);
    undoTimerRef.current = setTimeout(() => setUndoToast(null), Math.max(item.durationMs, UNDO_WINDOW_MS));
  }, []);
  useEffect(() => () => { if (undoTimerRef.current) clearTimeout(undoTimerRef.current); }, []);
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
  const leftRail = session.navMode === 'channels' ? (
    <ChannelBrowser selectedThreadId={selectedId} onSelectThread={(id) => { session.selectThread(id); setDrawerLeftOpen(false); }} mmUrl={session.mmUrl} onReload={session.reload} onNotice={handleNotice}
      renderTopicMenu={(topic) => (
        <DotMenu items={buildThreadMenuItems({ threadId: topic.id, mmUrl: session.mmUrl, postId: topic.id, pinned: topic.pinned, status: topic.triage_status ?? topic.status, onReload: session.reload, onNotice: handleNotice, onUndoNotice: showUndoToast })} label="Действия с топиком" rowKey={`topic-${topic.id}`} testId={`topic-dot-menu-${topic.id}`} menuTestId={`topic-dot-menu-surface-${topic.id}`} />
      )} />
  ) : <ThreadList threads={session.threads} selectedId={selectedId} onSelect={(id) => { session.selectThread(id); setDrawerLeftOpen(false); }} />;
  const centerPane = (
    <CenterWorkspace mode={session.navMode === 'search' ? 'search' : 'thread'} cameFromSearch={session.cameFromSearch} onReturnToSearch={session.returnToSearch}
      searchQuery={session.searchQuery} searchLlm={session.searchLlm} searchFastMode={session.searchFastMode} searchLatencyMs={session.searchLatencyMs}
      searchHits={session.searchHits} searchLlmAnswer={session.searchLlmAnswer} visitedIds={session.visitedIds} searchLoading={session.searchLoading}
      searchError={session.searchError} searchFocusSignal={session.searchFocusSignal} searchInputRef={session.searchInputRef}
      onSearchQueryChange={session.setSearchQuery} onSearchLlmChange={session.setSearchLlm} onSelectHit={session.handleSelectHit}
      selectedId={selectedId} selectedThread={selectedThread} detail={detail} passport={passport} isAlert={isAlert} isMuted={isMuted}
      enriching={session.enriching} rightPanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} channelKey={channelKey}
      channelNotifyEnabled={channelCfg ? channelCfg.notify_enabled : !isMuted} meUserId={meUserId}
      targetMessageId={session.targetMessageId} scrollNonce={session.scrollNonce} loadingMore={session.loadingMore}
      canMarkReply={session.canMarkReply} threadStatus={session.threadStatus} lastIsMe={session.lastIsMe}
      onSummarize={session.enrich} onOpenPassport={openPassport} onSavePassport={session.savePassport} onExplain={openSettings}
      onTriage={session.triage} onLoadMore={session.loadMoreMessages} onLoadAfter={session.loadAfterMessages}
      onReload={session.reload} onNotice={handleNotice} onUndoNotice={showUndoToast} onConnectMm={openSettings} />
  );
  const rightPane = (
    <SidePanel activeTab={ws.activeRightTab} onTabChange={ws.setActiveRightTab} passport={passport} enriching={session.enriching}
      onSavePassport={session.savePassport} onEnrichPassport={session.enrich} onNotice={handleNotice} threadId={selectedId}
      theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} uiSettings={uiSettings}
      onChannelUpdated={(cfg) => setChannelOverrides((p) => ({ ...p, ...(cfg.channel_id ? { [cfg.channel_id]: cfg } : {}), ...(cfg.channel_name ? { [cfg.channel_name]: cfg } : {}) }))} />
  );
  return (
    <div className="app">
      <TopBar status={session.status} meName={session.meName} sidePanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} theme={activeTheme}
        themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} onConnectMm={openSettings}
        onToggleSidePanel={() => ws.setRightPanelOpen(!ws.rightPanelOpen)} />
      <Tabs value={session.tab} navMode={session.navMode}
        onChange={(nextTab) => { session.setTab(nextTab); session.setNavMode('inbox'); if (ws.layout.drawer) setDrawerLeftOpen(true); }}
        onToggleChannels={() => { session.setNavMode((m) => (m === 'channels' ? 'inbox' : 'channels')); if (ws.layout.drawer) setDrawerLeftOpen(true); }}
        onOpenSearch={() => { session.openSearch(); setDrawerLeftOpen(false); }} />
      <NotificationStack notice={session.notice} error={session.error} notifications={session.notifications}
        onDismissNotice={() => session.setNotice(null)} onDismissError={() => session.setError(null)} onRetry={session.reload} onDismiss={session.dismissNotification} />
      <WorkspaceShell containerRef={workspaceRef} layout={ws.layout} leftWidth={ws.leftWidth} rightWidth={ws.rightWidth}
        rightPanelOpen={ws.rightPanelOpen} drawerLeftOpen={drawerLeftOpen} draggingSide={ws.draggingSide}
        onStartDrag={ws.startDrag} onStep={ws.stepResize} onReset={ws.resetWidth} onCloseDrawers={() => setDrawerLeftOpen(false)}
        leftRail={leftRail} center={centerPane} rightPane={rightPane} />
      {undoToast && (
        <div className="toast" role="status" data-testid="undo-toast" style={UNDO_TOAST_STYLE}>
          <span className="toast__body">{undoToast.message}</span>
          <button type="button" className="btn-secondary" data-testid="undo-toast-btn" onClick={handleUndo}>Отменить</button>
          <button type="button" className="toast__dismiss" aria-label="Скрыть уведомление" onClick={clearUndo}>✕</button>
        </div>
      )}
    </div>
  );
}
