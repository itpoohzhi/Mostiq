import GlobalFeedView from './feed/GlobalFeedView';
import { type RefObject } from 'react';
import type { ChannelSummary, ExtendedPassport, MentionInteraction, ThreadDetail, ThreadSummary } from '../api';
import type { MmSendResult } from '../api/realtimeTypes';
import { ChannelFeedPanel } from './ChannelFeedPanel';
import type { ComposerReplyTarget } from './ComposerShell';
import type { SearchLlmInfo } from './SearchLlmPanel';
import SearchWorkspace, { type SearchHitItem } from './SearchWorkspace';
import ThreadOrContext from './feed/ThreadOrContext';
import type { UndoNoticeFn } from './menu/menuActions';

interface Props {
  mode: 'feed' | 'thread' | 'search';
  cameFromSearch: boolean;
  onReturnToSearch: () => void;
  searchQuery: string;
  searchLlm: boolean;
  searchFastMode: boolean;
  searchLatencyMs: number | null;
  searchHits: SearchHitItem[];
  searchLlmAnswer: string | null;
  searchLlmInfo?: SearchLlmInfo;
  visitedIds: Record<string, boolean>;
  searchLoading: boolean;
  searchError: string | null;
  searchFocusSignal: number;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSearchQueryChange: (val: string) => void;
  onSearchLlmChange: (val: boolean) => void;
  onSelectHit: (hit: SearchHitItem) => void;
  llmPendingInput?: boolean;
  onSubmitSearch?: () => void;
  onCompositionChange?: (composing: boolean) => void;
  selectedId: string | null;
  selectedChannel?: ChannelSummary | null;
  channelFocusPostId?: string;
  onSelectThread?: (id: string, focusPostId?: string) => void;
  onOpenChannel?: (channelId: string) => void;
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
  onReplyFromFeed?: (target: ComposerReplyTarget, focusPostId: string) => void;
  pendingReplyTarget?: ComposerReplyTarget | null;
  onConsumePendingReplyTarget?: () => void;
  /** AD-005: единый DTO интерактива @упоминаний; пробрасывается в MessageFeed. */
  mentionContext?: MentionInteraction;
}

export default function CenterWorkspace(props: Props) {
  if (props.mode === 'feed') {
    return (
      <main className="thread-pane center-workspace" data-testid="center-workspace">
        <GlobalFeedView mmUrl={props.mmUrl} meUserId={props.meUserId} onOpenThread={props.onSelectThread ?? (() => {})}
          onOpenChannel={props.onOpenChannel} onReplyToPost={props.onReplyFromFeed} onNotice={props.onNotice}
          onUndoNotice={props.onUndoNotice} mentionContext={props.mentionContext} />
      </main>
    );
  }
  if (props.mode === 'search') {
    return (
      <main className="thread-pane center-workspace center-workspace--search" data-testid="center-workspace">
        <SearchWorkspace
          query={props.searchQuery} llmAssist={props.searchLlm} fastMode={props.searchFastMode}
          llmAvailable={props.llmAvailable} llmStatusReason={props.llmStatusReason}
          latencyMs={props.searchLatencyMs} hits={props.searchHits} llmAnswer={props.searchLlmAnswer} llm={props.searchLlmInfo}
          visitedIds={props.visitedIds} loading={props.searchLoading} error={props.searchError}
          focusSignal={props.searchFocusSignal} inputRef={props.searchInputRef}
          onQueryChange={props.onSearchQueryChange} onLlmAssistChange={props.onSearchLlmChange}
          onSelectHit={props.onSelectHit} llmPendingInput={props.llmPendingInput}
          onSubmitSearch={props.onSubmitSearch} onCompositionChange={props.onCompositionChange}
        />
      </main>
    );
  }

  if (props.selectedChannel) {
    return (
      <main className="thread-pane center-workspace" data-testid="center-workspace">
        <ChannelFeedPanel channel={props.selectedChannel} meUserId={props.meUserId} mmUrl={props.mmUrl} mmConnected={props.mmConnected}
          aroundPostId={props.channelFocusPostId} focusPostId={props.channelFocusPostId} scrollNonce={props.scrollNonce}
          mentionContext={props.mentionContext} onSelectThread={props.onSelectThread} onNotice={props.onNotice} onSent={props.onSent} />
      </main>
    );
  }

  return (
    <main className="thread-pane center-workspace" data-testid="center-workspace">
      <ThreadOrContext
        {...props}
        pendingReplyTarget={props.pendingReplyTarget}
        onConsumePendingReplyTarget={props.onConsumePendingReplyTarget}
      />
    </main>
  );
}
