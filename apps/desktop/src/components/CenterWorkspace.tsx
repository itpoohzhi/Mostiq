import type { RefObject } from 'react';
import type { ExtendedPassport, MentionInteraction, ThreadDetail, ThreadSummary } from '../api';
import type { MmSendResult } from '../api/realtimeTypes';
import DraftComposer from './DraftComposer';
import MessageFeed from './MessageFeed';
import SearchWorkspace, { type SearchHitItem } from './SearchWorkspace';
import ThreadHeader from './ThreadHeader';
import TriageBar from './TriageBar';
import type { UndoNoticeFn } from './menu/menuActions';

interface Props {
  mode: 'thread' | 'search';
  cameFromSearch: boolean;
  onReturnToSearch: () => void;
  searchQuery: string;
  searchLlm: boolean;
  searchFastMode: boolean;
  searchLatencyMs: number | null;
  searchHits: SearchHitItem[];
  searchLlmAnswer: string | null;
  visitedIds: Record<string, boolean>;
  searchLoading: boolean;
  searchError: string | null;
  searchFocusSignal: number;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSearchQueryChange: (val: string) => void;
  onSearchLlmChange: (val: boolean) => void;
  onSelectHit: (hit: SearchHitItem) => void;
  selectedId: string | null;
  selectedThread?: ThreadSummary;
  detail: ThreadDetail | null;
  passport: ExtendedPassport | null;
  isAlert: boolean;
  isMuted: boolean;
  enriching: boolean;
  rightPanelOpen: boolean;
  mmUrl: string;
  channelKey: string;
  channelNotifyEnabled: boolean;
  meUserId: string | null;
  targetMessageId: string | null;
  scrollNonce: number;
  loadingMore: boolean;
  canMarkReply: boolean;
  threadStatus?: string;
  lastIsMe: boolean;
  onSummarize: () => void;
  onOpenPassport: () => void;
  onSavePassport: (patch: Record<string, unknown>) => void;
  onExplain: () => void;
  onTriage: (action: string) => void;
  onLoadMore: () => void;
  onLoadAfter: () => void;
  onReload: () => void;
  onNotice: (msg: string) => void;
  onUndoNotice: UndoNoticeFn;
  onConnectMm: () => void;
  llmAvailable?: boolean;
  llmStatusReason?: string | null;
  mmConnected?: boolean;
  onSent?: (result: MmSendResult) => void;
  /** AD-005: единый DTO интерактива @упоминаний; пробрасывается в MessageFeed. */
  mentionContext?: MentionInteraction;
}

export default function CenterWorkspace(props: Props) {
  if (props.mode === 'search') {
    return (
      <main className="thread-pane center-workspace center-workspace--search" data-testid="center-workspace">
        <SearchWorkspace
          query={props.searchQuery} llmAssist={props.searchLlm} fastMode={props.searchFastMode}
          llmAvailable={props.llmAvailable} llmStatusReason={props.llmStatusReason}
          latencyMs={props.searchLatencyMs} hits={props.searchHits} llmAnswer={props.searchLlmAnswer}
          visitedIds={props.visitedIds} loading={props.searchLoading} error={props.searchError}
          focusSignal={props.searchFocusSignal} inputRef={props.searchInputRef}
          onQueryChange={props.onSearchQueryChange} onLlmAssistChange={props.onSearchLlmChange}
          onSelectHit={props.onSelectHit}
        />
      </main>
    );
  }

  const { detail, passport, selectedId, selectedThread } = props;
  const lastMsg = detail?.messages[detail.messages.length - 1];

  return (
    <main className="thread-pane center-workspace" data-testid="center-workspace">
      {props.cameFromSearch && (
        <div className="search-return-bar" data-testid="search-return-bar">
          <button type="button" className="btn-secondary slim-btn" onClick={props.onReturnToSearch}>
            ← К результатам поиска
          </button>
        </div>
      )}
      <ThreadHeader
        passport={passport} isAlert={props.isAlert} isMuted={props.isMuted} enriching={props.enriching}
        rightPanelOpen={props.rightPanelOpen} onSummarize={props.onSummarize} onOpenPassport={props.onOpenPassport}
        onSavePassport={props.onSavePassport} onExplain={props.onExplain} mmUrl={props.mmUrl}
        postId={selectedId ?? undefined} channelId={props.channelKey || undefined} userId={lastMsg?.user_id}
        pinned={selectedThread?.pinned} channelNotifyEnabled={props.channelNotifyEnabled}
        quoteAuthor={lastMsg?.author} quoteText={lastMsg?.text}
        onReload={props.onReload} onNotice={props.onNotice} onUndoNotice={props.onUndoNotice}
      />
      {selectedId && (
        <TriageBar
          threadId={selectedId} mmUrl={props.mmUrl} status={props.threadStatus} pinned={selectedThread?.pinned}
          lastIsMe={props.lastIsMe} needsReplyReason={detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason}
          postsCount={detail?.total_posts} onTriage={props.onTriage}
        />
      )}
      {detail?.sync_incomplete && (
        <div className="sync-incomplete-banner" data-testid="sync-incomplete-banner">
          Показана доступная часть истории — выполняется фоновая досинхронизация треда…
        </div>
      )}
      <MessageFeed
        messages={detail?.messages ?? []} threadId={selectedId} meUserId={props.meUserId}
        highlightMessageId={props.targetMessageId} scrollNonce={props.scrollNonce} totalPosts={detail?.total_posts}
        hasMoreBefore={detail?.has_more_before} loadingMore={props.loadingMore} canMarkReply={props.canMarkReply}
        onConnectMm={props.onConnectMm} onMarkAnswered={() => props.onTriage('answered')}
        onMarkNoReply={() => props.onTriage('no_reply_needed')} onLoadMore={props.onLoadMore}
        mentionContext={props.mentionContext} onNotice={props.onNotice}
      />
      {detail?.has_more_after && (
        <div className="feed-load-more feed-load-after">
          <button type="button" data-testid="feed-load-after-btn" onClick={props.onLoadAfter} disabled={props.loadingMore}>
            {props.loadingMore ? 'Загрузка…' : 'Загрузить новее'}
          </button>
        </div>
      )}
      {selectedId && (
        <DraftComposer threadId={selectedId} mmUrl={props.mmUrl} disabled={props.mmConnected === false} onSent={props.onSent} />
      )}
    </main>
  );
}
