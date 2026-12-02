import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, getBridge, type DirectoryUser, type MentionInteraction } from './api';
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
import { useLlmAvailability } from './hooks/useLlmAvailability';
import { useThreadSession } from './hooks/useThreadSession';
import { useUiSettings } from './hooks/useUiSettings';
import { useUsersDirectory } from './hooks/useUsersDirectory';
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
  const [dmRequest, setDmRequest] = useState<{ channelId: string; nonce: number } | null>(null);
  const [mmConnected, setMmConnected] = useState(true);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const session = useThreadSession();
  const coreReady = session.status?.state === 'ready';
  const llm = useLlmAvailability({ coreReady });
  const uiSettings = useUiSettings(coreReady);
  const ws = useWorkspaceLayout(workspaceRef, coreReady);
  const directory = useUsersDirectory({ enabled: coreReady, reloadKey: session.reloadKey });
  const activeTheme = normalizeTheme(uiSettings.theme);
  const openPassport = useCallback(() => ws.setActiveRightTab('passport'), [ws.setActiveRightTab]);
  const openSettings = useCallback(() => ws.setActiveRightTab('settings'), [ws.setActiveRightTab]);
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
  const handleSent = useCallback(() => { handleNotice('Сообщение отправлено в Mattermost'); session.reload(); }, [handleNotice, session.reload]);
  // REQ-07: догрузка «Треды» (offset >= 0, total/has_more) — >500 тредов доступны подгрузкой.
  const [extraThreads, setExtraThreads] = useState<{ tabKey: number; items: typeof session.threads; hasMore: boolean; total: number | null; loading: boolean }>({ tabKey: -1, items: [], hasMore: false, total: null, loading: false });
  const loadMoreThreads = useCallback(async () => {
    const offset = session.threads.length + (extraThreads.tabKey === session.reloadKey ? extraThreads.items.length : 0);
    setExtraThreads((p) => ({ ...p, loading: true }));
    try {
      const page = await api.inbox('threads', { offset, limit: 500 });
      setExtraThreads((p) => { const base = p.tabKey === session.reloadKey ? p.items : []; const seen = new Set(session.threads.map((t) => t.id)); return { tabKey: session.reloadKey, items: [...base, ...page.threads.filter((t) => t.id && !seen.has(t.id))], hasMore: Boolean(page.has_more), total: page.total ?? null, loading: false }; });
    } catch (err) { session.setError(String(err)); setExtraThreads((p) => ({ ...p, loading: false })); }
  }, [session.threads, session.reloadKey, extraThreads.tabKey, extraThreads.items.length, session.setError]);
  const threadsPage = extraThreads.tabKey === session.reloadKey ? extraThreads : { items: [], hasMore: Boolean(session.tab === 'threads' && session.threads.length > 0), total: null, loading: false };
  const visibleThreads = useMemo(() => session.tab === 'threads' && threadsPage.items.length > 0 ? [...session.threads, ...threadsPage.items] : session.threads, [session.tab, session.threads, threadsPage.items]);
  const searchMention = useCallback((user: DirectoryUser) => { session.openSearch(); session.setSearchQuery(`@${user.username}`); setDrawerLeftOpen(false); }, [session.openSearch, session.setSearchQuery]);
  const openDm = useCallback((user: DirectoryUser) => {
    if (!user.dm_channel_id) return;
    session.setNavMode('channels'); setDrawerLeftOpen(true);
    setDmRequest((p) => ({ channelId: user.dm_channel_id as string, nonce: (p?.nonce ?? 0) + 1 }));
  }, [session.setNavMode]);
  const mentionContext = useMemo<MentionInteraction>(() => ({ users: directory.users, resolveUsers: directory.resolve, onSearchMention: searchMention, onOpenDm: openDm }), [directory.users, directory.resolve, searchMention, openDm]);
  const leftRail = session.navMode === 'channels' ? (
    <ChannelBrowser selectedThreadId={selectedId} onSelectThread={(id) => { session.selectThread(id); setDrawerLeftOpen(false); }} mmUrl={session.mmUrl} onReload={session.reload} onNotice={handleNotice} openDmRequest={dmRequest}
      renderTopicMenu={(topic) => (
        <DotMenu items={buildThreadMenuItems({ threadId: topic.id, mmUrl: session.mmUrl, postId: topic.id, pinned: topic.pinned, status: topic.triage_status ?? topic.status, llmAvailable: llm.llmAvailable, llmStatusReason: llm.llmStatusReason, onReload: session.reload, onNotice: handleNotice, onUndoNotice: showUndoToast })} label="Действия с топиком" rowKey={`topic-${topic.id}`} testId={`topic-dot-menu-${topic.id}`} menuTestId={`topic-dot-menu-surface-${topic.id}`} />
      )} />
  ) : (
    <div className="rail-stack" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, height: '100%' }}>
      <ThreadList threads={visibleThreads} selectedId={selectedId} onSelect={(id) => { session.selectThread(id); setDrawerLeftOpen(false); }} />
      {session.tab === 'threads' && (threadsPage.hasMore || threadsPage.items.length > 0) && (
        <div className="feed-load-more" style={{ flexShrink: 0, padding: 'var(--space-2)' }}>
          <button type="button" data-testid="threads-load-more-btn" disabled={threadsPage.loading} onClick={() => void loadMoreThreads()}>{threadsPage.loading ? 'Загрузка…' : 'Загрузить ещё треды'}</button>
          {threadsPage.total != null && <p className="muted-text" data-testid="threads-total" style={{ margin: 0 }}>{`Загружено ${visibleThreads.length} из ${threadsPage.total}`}</p>}
        </div>)}
    </div>
  );
  const centerPane = (
    <CenterWorkspace mode={session.navMode === 'search' ? 'search' : 'thread'} cameFromSearch={session.cameFromSearch} onReturnToSearch={session.returnToSearch}
      searchQuery={session.searchQuery} searchLlm={session.searchLlm} searchFastMode={session.searchFastMode} searchLatencyMs={session.searchLatencyMs} searchHits={session.searchHits} searchLlmAnswer={session.searchLlmAnswer} visitedIds={session.visitedIds} searchLoading={session.searchLoading}
      searchError={session.searchError} searchFocusSignal={session.searchFocusSignal} searchInputRef={session.searchInputRef} onSearchQueryChange={session.setSearchQuery} onSearchLlmChange={session.setSearchLlm} onSelectHit={session.handleSelectHit}
      selectedId={selectedId} selectedThread={selectedThread} detail={detail} passport={passport} isAlert={isAlert} isMuted={isMuted} enriching={session.enriching} rightPanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} channelKey={channelKey}
      channelNotifyEnabled={channelCfg ? channelCfg.notify_enabled : !isMuted} meUserId={meUserId} mentionContext={mentionContext} targetMessageId={session.targetMessageId} scrollNonce={session.scrollNonce} loadingMore={session.loadingMore}
      canMarkReply={session.canMarkReply} threadStatus={session.threadStatus} lastIsMe={session.lastIsMe} onSummarize={session.enrich} onOpenPassport={openPassport} onSavePassport={session.savePassport} onExplain={openSettings}
      onTriage={session.triage} onLoadMore={session.loadMoreMessages} onLoadAfter={session.loadAfterMessages} onReload={session.reload} onNotice={handleNotice} onUndoNotice={showUndoToast} onConnectMm={openSettings}
      llmAvailable={llm.llmAvailable} llmStatusReason={llm.llmStatusReason} mmConnected={mmConnected} onSent={handleSent} />
  );
  const rightPane = (
    <SidePanel activeTab={ws.activeRightTab} onTabChange={ws.setActiveRightTab} passport={passport} enriching={session.enriching}
      coreReady={coreReady} llmAvailable={llm.llmAvailable} llmStatusReason={llm.llmStatusReason}
      onSavePassport={session.savePassport} onEnrichPassport={session.enrich} onNotice={handleNotice} threadId={selectedId}
      theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)} uiSettings={uiSettings}
      onChannelUpdated={(cfg) => setChannelOverrides((p) => ({ ...p, ...(cfg.channel_id ? { [cfg.channel_id]: cfg } : {}), ...(cfg.channel_name ? { [cfg.channel_name]: cfg } : {}) }))} />
  );
  return (
    <div className="app">
      <TopBar status={session.status} meName={session.meName} sidePanelOpen={ws.rightPanelOpen} mmUrl={session.mmUrl} theme={activeTheme} themeStatusText={uiSettings.statusText}
        onThemeChange={(t) => void uiSettings.setPreset(t)} onConnectMm={openSettings} onToggleSidePanel={() => ws.setRightPanelOpen(!ws.rightPanelOpen)} />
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
      {undoToast && <div className="toast" role="status" data-testid="undo-toast" style={UNDO_TOAST_STYLE}>
        <span className="toast__body">{undoToast.message}</span>
        <button type="button" className="btn-secondary" data-testid="undo-toast-btn" onClick={handleUndo}>Отменить</button>
        <button type="button" className="toast__dismiss" aria-label="Скрыть уведомление" onClick={clearUndo}>✕</button>
      </div>}
    </div>
  );
}
