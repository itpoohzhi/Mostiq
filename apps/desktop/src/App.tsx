import { useCallback, useEffect, useRef, useState } from 'react';
import { ChannelBrowser, Tabs, ThreadList } from './components/Navigation';
import DraftComposer from './components/DraftComposer';
import MessageFeed from './components/MessageFeed';
import NotificationStack from './components/NotificationStack';
import ThreadHeader from './components/ThreadHeader';
import TopBar from './components/TopBar';
import TriageBar from './components/TriageBar';
import SelfUnknownBanner from './components/feed/SelfUnknownBanner';
import { DotMenu } from './components/menu/DotMenu';
import { UNDO_WINDOW_MS, type UndoNotice, type UndoNoticeFn } from './components/menu/menuActions';
import { buildThreadMenuItems } from './components/menu/threadMenuItems';
import SidePanel, { type SidePanelTab } from './components/SidePanel';
import type { ChannelSettings } from './components/SettingsPanel';
import { useThreadSession } from './hooks/useThreadSession';
import { useUiSettings } from './hooks/useUiSettings';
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
  const [sidePanelOpen, setSidePanelOpen] = useState(true);
  const [sideTab, setSideTab] = useState<SidePanelTab>('search');
  const [focusSignal] = useState(0);
  const [channelOverrides, setChannelOverrides] = useState<Record<string, ChannelSettings>>({});
  const [undoToast, setUndoToast] = useState<UndoNotice | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const openSearchPanel = useCallback(() => { setSidePanelOpen(true); setSideTab('search'); }, []);
  const openSettingsPanel = useCallback(() => { setSidePanelOpen(true); setSideTab('settings'); }, []);
  const session = useThreadSession(openSearchPanel);
  const uiSettings = useUiSettings(session.status?.state === 'ready');
  const activeTheme = normalizeTheme(uiSettings.theme);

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
  const lastMsg = detail?.messages[detail.messages.length - 1];
  const handleNotice = useCallback((msg: string) => {
    session.setNotice(msg);
    if (msg === 'Цитата добавлена в локальный черновик' && selectedId) syncDraftInput(selectedId);
  }, [selectedId, session.setNotice]);

  return (
    <div className="app">
      <TopBar
        status={session.status} meName={session.meName} sidePanelOpen={sidePanelOpen} mmUrl={session.mmUrl}
        theme={activeTheme} themeStatusText={uiSettings.statusText} onThemeChange={(t) => void uiSettings.setPreset(t)}
        onConnectMm={openSettingsPanel} onToggleSidePanel={() => setSidePanelOpen((v) => !v)}
      />
      <Tabs
        value={session.tab} navMode={session.navMode}
        onChange={(nextTab) => { session.setTab(nextTab); session.setNavMode('inbox'); }}
        onToggleChannels={() => session.setNavMode((m) => (m === 'inbox' ? 'channels' : 'inbox'))}
        searchQuery={session.searchQuery} searchLlm={session.searchLlm}
        onSearchQueryChange={(val) => { session.setSearchQuery(val); if (val.trim().length >= 2) openSearchPanel(); }}
        onSearchLlmChange={session.setSearchLlm} onOpenSearch={session.openSearch} searchInputRef={session.searchInputRef}
      />
      <NotificationStack
        notice={session.notice} error={session.error} notifications={session.notifications}
        onDismissNotice={() => session.setNotice(null)} onDismissError={() => session.setError(null)}
        onRetry={session.reload} onDismiss={session.dismissNotification}
      />
      <div className={sidePanelOpen ? 'layout workspace-grid' : 'layout'}>
        {session.navMode === 'channels' ? (
          <ChannelBrowser
            selectedThreadId={selectedId} onSelectThread={session.selectThread}
            renderTopicMenu={(topic) => (
              <DotMenu items={buildThreadMenuItems({ threadId: topic.id, mmUrl: session.mmUrl, postId: topic.id, pinned: topic.pinned, status: topic.triage_status ?? topic.status, onReload: session.reload, onNotice: handleNotice, onUndoNotice: showUndoToast })} label="Действия с топиком" rowKey={`topic-${topic.id}`} testId={`topic-dot-menu-${topic.id}`} menuTestId={`topic-dot-menu-surface-${topic.id}`} />
            )}
          />
        ) : <ThreadList threads={session.threads} selectedId={selectedId} onSelect={session.selectThread} />}
        <main className="thread-pane">
          <ThreadHeader
            passport={passport} isAlert={isAlert} isMuted={isMuted} enriching={session.enriching}
            onSummarize={session.enrich} onOpenPassport={() => { setSidePanelOpen(true); setSideTab('passport'); }}
            mmUrl={session.mmUrl} postId={selectedId ?? undefined} channelId={channelKey || undefined} userId={lastMsg?.user_id}
            pinned={selectedThread?.pinned} channelNotifyEnabled={channelCfg ? channelCfg.notify_enabled : !isMuted}
            quoteAuthor={lastMsg?.author} quoteText={lastMsg?.text} onReload={session.reload} onNotice={handleNotice} onUndoNotice={showUndoToast}
          />
          {selectedId && (
            <TriageBar
              threadId={selectedId} mmUrl={session.mmUrl} status={session.threadStatus} pinned={selectedThread?.pinned}
              lastIsMe={session.lastIsMe} needsReplyReason={detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason}
              postsCount={detail?.total_posts} onTriage={session.triage}
            />
          )}
          {detail && <SelfUnknownBanner meUserId={meUserId} onConnectMm={openSettingsPanel} />}
          <MessageFeed
            messages={detail?.messages ?? []} threadId={selectedId} meUserId={meUserId} highlightMessageId={session.targetMessageId}
            scrollNonce={session.scrollNonce} totalPosts={detail?.total_posts} hasMoreBefore={detail?.has_more_before}
            loadingMore={session.loadingMore} canMarkReply={session.canMarkReply}
            onMarkAnswered={() => session.triage('answered')} onMarkNoReply={() => session.triage('no_reply_needed')} onLoadMore={session.loadMoreMessages}
          />
          {selectedId && <DraftComposer threadId={selectedId} mmUrl={session.mmUrl} />}
        </main>
        {sidePanelOpen && (
          <SidePanel
            activeTab={sideTab} onTabChange={setSideTab} searchQuery={session.searchQuery} searchLlm={session.searchLlm}
            searchHits={session.searchHits} searchLlmAnswer={session.searchLlmAnswer} visitedIds={session.visitedIds}
            searchLoading={session.searchLoading} searchError={session.searchError} focusSignal={focusSignal}
            onSearchQueryChange={session.setSearchQuery} onSearchLlmChange={session.setSearchLlm} onSelectHit={session.handleSelectHit}
            passport={passport} enriching={session.enriching} onSavePassport={session.savePassport} onEnrichPassport={session.enrich}
            threadId={selectedId} theme={activeTheme} themeStatusText={uiSettings.statusText}
            onThemeChange={(t) => void uiSettings.setPreset(t)} uiSettings={uiSettings}
            onChannelUpdated={(cfg) => setChannelOverrides((prev) => ({
              ...prev,
              ...(cfg.channel_id ? { [cfg.channel_id]: cfg } : {}),
              ...(cfg.channel_name ? { [cfg.channel_name]: cfg } : {}),
            }))}
          />
        )}
      </div>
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
