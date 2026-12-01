import { useCallback, useState } from 'react';
import { Tabs, ThreadList } from './components/Navigation';
import ChannelBrowser from './components/ChannelBrowser';
import DraftComposer from './components/DraftComposer';
import MessageFeed from './components/MessageFeed';
import NotificationStack from './components/NotificationStack';
import StickyPassport from './components/StickyPassport';
import TopBar from './components/TopBar';
import TriageBar from './components/TriageBar';
import SidePanel, { type SidePanelTab } from './components/SidePanel';
import type { ChannelSettings } from './components/SettingsPanel';
import { useTheme } from './hooks/useTheme';
import { useThreadSession } from './hooks/useThreadSession';

export default function App() {
  const [sidePanelOpen, setSidePanelOpen] = useState(true);
  const [sideTab, setSideTab] = useState<SidePanelTab>('search');
  const [focusSignal] = useState(0);
  const [channelOverrides, setChannelOverrides] = useState<Record<string, ChannelSettings>>({});

  const openSearchPanel = useCallback(() => { setSidePanelOpen(true); setSideTab('search'); }, []);
  const session = useThreadSession(openSearchPanel);
  const { theme, statusText: themeStatusText, setTheme } = useTheme(session.status?.state === 'ready');

  const { passport, selectedThread, detail, selectedId } = session;
  const channelKey = passport?.channel_id || passport?.channel_name || '';
  const channelCfg = channelKey ? channelOverrides[channelKey] : undefined;
  const isAlert = Boolean(channelCfg?.is_alert ?? passport?.is_alert ?? /^(alert|inc)/i.test(passport?.channel_name ?? ''));
  const isMuted = Boolean((channelCfg && !channelCfg.notify_enabled) || passport?.is_muted || (selectedThread as { muted?: boolean } | undefined)?.muted);

  return (
    <div className="app">
      <TopBar
        status={session.status} meName={session.meName} sidePanelOpen={sidePanelOpen} mmUrl={session.mmUrl}
        theme={theme} themeStatusText={themeStatusText} onThemeChange={(t) => void setTheme(t)}
        onConnectMm={() => { setSidePanelOpen(true); setSideTab('settings'); }}
        onToggleSidePanel={() => setSidePanelOpen((v) => !v)}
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
        {session.navMode === 'channels'
          ? <ChannelBrowser selectedThreadId={selectedId} onSelectThread={session.selectThread} />
          : <ThreadList threads={session.threads} selectedId={selectedId} onSelect={session.selectThread} />}
        <main className="thread-pane">
          <StickyPassport
            passport={passport} isAlert={isAlert} isMuted={isMuted} enriching={session.enriching}
            onSummarize={session.enrich} onOpenPassport={() => { setSidePanelOpen(true); setSideTab('passport'); }}
          />
          {selectedId && (
            <TriageBar
              threadId={selectedId} mmUrl={session.mmUrl} status={session.threadStatus}
              pinned={selectedThread?.pinned} lastIsMe={session.lastIsMe}
              needsReplyReason={detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason}
              postsCount={detail?.total_posts} onTriage={session.triage}
            />
          )}
          <MessageFeed
            messages={detail?.messages ?? []} threadId={selectedId} highlightMessageId={session.targetMessageId}
            scrollNonce={session.scrollNonce} totalPosts={detail?.total_posts} hasMoreBefore={detail?.has_more_before}
            loadingMore={session.loadingMore} canMarkReply={session.canMarkReply}
            onMarkAnswered={() => session.triage('answered')} onMarkNoReply={() => session.triage('no_reply_needed')}
            onLoadMore={session.loadMoreMessages}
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
            threadId={selectedId} theme={theme} themeStatusText={themeStatusText} onThemeChange={(t) => void setTheme(t)}
            onChannelUpdated={(cfg) => { const key = cfg.channel_id || cfg.channel_name; if (key) setChannelOverrides((prev) => ({ ...prev, [key]: cfg })); }}
          />
        )}
      </div>
    </div>
  );
}
