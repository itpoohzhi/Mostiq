import { useAutoLoadBottom } from '../../hooks/useAutoLoadBottom';
import { useEffect, useState } from 'react';
import type { ChannelSummary, ExtendedPassport, MentionInteraction, ThreadDetail, ThreadSummary } from '../../api';
import type { MmSendResult } from '../../api/realtimeTypes';
import { ChannelFeedPanel } from '../ChannelFeedPanel';
import type { ComposerReplyTarget } from '../ComposerShell';
import DraftComposer from '../DraftComposer';
import MessageFeed from '../MessageFeed';
import ThreadHeader from '../ThreadHeader';
import type { UndoNoticeFn } from '../menu/menuActions';
import { resolveBotIdentity } from '../../lib/botIdentity';
import { resolveCenterViewMode } from './centerMode';

export interface ThreadOrContextProps {
  cameFromSearch: boolean;
  onReturnToSearch: () => void;
  selectedId: string | null;
  selectedChannel?: ChannelSummary | null;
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
  mmConnected?: boolean;
  llmAvailable?: boolean; llmStatusReason?: string | null;
  onSent?: (result: MmSendResult) => void;
  mentionContext?: MentionInteraction;
  pendingReplyTarget?: ComposerReplyTarget | null;
  onConsumePendingReplyTarget?: () => void;
}

function focusComposerInput(): void {
  const run = () => document.querySelector<HTMLTextAreaElement>('[data-testid="draft-composer-input"]')?.focus();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else run();
}

const messageScrollBefore = (node: HTMLDivElement) => node.previousElementSibling instanceof HTMLElement && node.previousElementSibling.classList.contains('feed-scroll') ? node.previousElementSibling : null;

type AttachmentLike = { title?: string; text?: string; pretext?: string; fallback?: string };
function attachmentText(att?: AttachmentLike | null): string {
  if (!att) return '';
  return [att.title, att.pretext, att.text, att.fallback].map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean).join(' — ');
}
function resolveRootText(detail: ThreadDetail | null, passport: ExtendedPassport | null, threadId: string | null): string | null {
  const explicit = (detail as { root_text?: string } | null)?.root_text ?? (passport as { root_text?: string } | null)?.root_text;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();
  const messages = detail?.messages ?? [];
  const root = messages.find((m) => m.id === threadId || !m.root_id)
    ?? messages.flatMap((m) => m.collapsed_items ?? []).find((m) => m.id === threadId || !m.root_id)
    ?? (!detail?.has_more_before ? messages[0] : undefined);
  if (!root) return null;
  const body = (root.text || (root as { message?: string }).message || '').trim();
  if (body) return body;
  const atts = (root.webhook?.attachments?.length ? root.webhook.attachments : Array.isArray(root.props?.attachments) ? root.props.attachments : undefined) as AttachmentLike[] | undefined;
  return atts?.map(attachmentText).find(Boolean) || null;
}

function syntheticChannel(props: ThreadOrContextProps): ChannelSummary {
  const passport = props.detail?.passport as ExtendedPassport | null | undefined;
  const id = passport?.channel_id || props.channelKey;
  return {
    id,
    type: props.selectedThread?.channel_type || (passport?.is_dm ? 'D' : 'O'),
    name: passport?.channel_name ?? props.selectedThread?.channel_name ?? id,
    display_name: passport?.resolved_display_name ?? props.selectedThread?.resolved_display_name
      ?? passport?.channel_name ?? props.selectedThread?.channel_name ?? id,
    threads_count: 0,
    unread_count: 0,
  };
}

export default function ThreadOrContext(props: ThreadOrContextProps) {
  const [replyTarget, setReplyTarget] = useState<ComposerReplyTarget | null>(null);
  const [feedScrolled, setFeedScrolled] = useState(false);
  const { detail, passport, selectedId, selectedThread } = props;
  const isChannelContext = resolveCenterViewMode(detail, selectedThread, props.channelKey) === 'channel-context';
  useEffect(() => {
    setFeedScrolled(false);
    if (!props.pendingReplyTarget || props.pendingReplyTarget.threadId !== props.selectedId) {
      setReplyTarget(null);
    }
  }, [props.selectedId]);
  useEffect(() => {
    if (isChannelContext || !props.pendingReplyTarget || props.pendingReplyTarget.threadId !== props.selectedId) return;
    setReplyTarget(props.pendingReplyTarget);
    focusComposerInput();
    props.onConsumePendingReplyTarget?.();
  }, [isChannelContext, props.pendingReplyTarget, props.selectedId, props.onConsumePendingReplyTarget]);
  const sentinel = useAutoLoadBottom({ hasMore: detail?.has_more_after, loadingMore: props.loadingMore, onLoadMore: props.onLoadAfter, enabled: !isChannelContext, itemCount: detail?.messages.length, getScrollElement: messageScrollBefore, resetKey: selectedId });
  const returnBar = props.cameFromSearch ? (
    <div className="search-return-bar" data-testid="search-return-bar">
      <button type="button" className="btn-secondary slim-btn" onClick={props.onReturnToSearch}>← К результатам поиска</button>
    </div>
  ) : null;

  if (isChannelContext) {
    const focusPostId = props.targetMessageId ?? undefined;
    return (
      <>
        {returnBar}
        <ChannelFeedPanel
          channel={syntheticChannel(props)} meUserId={props.meUserId} mmUrl={props.mmUrl}
          mmConnected={props.mmConnected} mentionContext={props.mentionContext}
          aroundPostId={focusPostId} focusPostId={focusPostId} scrollNonce={props.scrollNonce}
          initialReplyTarget={props.pendingReplyTarget} onConsumeInitialReplyTarget={props.onConsumePendingReplyTarget}
          onSelectThread={props.onSelectThread} onOpenThread={props.onSelectThread}
          onNotice={props.onNotice} onSent={props.onSent} peerName={selectedThread?.peer_name}
        />
      </>
    );
  }

  const lastMsg = detail?.messages[detail.messages.length - 1];
  return (
    <>
      {returnBar}
      <ThreadHeader
        llmAvailable={props.llmAvailable} llmStatusReason={props.llmStatusReason}
        passport={passport} rootText={resolveRootText(detail, passport, selectedId)} isAlert={props.isAlert} isMuted={props.isMuted} enriching={props.enriching}
        rightPanelOpen={props.rightPanelOpen} postsCount={detail?.total_posts} lastIsMe={props.lastIsMe}
        scrolled={feedScrolled} peerName={selectedThread?.peer_name} lastPostAt={lastMsg?.ts ?? selectedThread?.last_post_at}
        needsReplyReason={detail?.needs_reply_reason ?? selectedThread?.needs_reply_reason} onTriage={props.onTriage}
        onSummarize={props.onSummarize} onOpenPassport={props.onOpenPassport}
        onSavePassport={props.onSavePassport} onExplain={props.onExplain} onOpenChannel={props.onOpenChannel} mmUrl={props.mmUrl}
        postId={selectedId ?? undefined} channelId={props.channelKey || undefined} userId={lastMsg?.user_id}
        pinned={selectedThread?.pinned} channelNotifyEnabled={props.channelNotifyEnabled}
        quoteAuthor={lastMsg?.author} quoteText={lastMsg?.text}
        onReload={props.onReload} onNotice={props.onNotice} onUndoNotice={props.onUndoNotice}
      />
      {detail?.sync_incomplete && (
        <div className="sync-incomplete-banner" data-testid="sync-incomplete-banner">Показана доступная часть истории — выполняется фоновая досинхронизация треда…</div>
      )}
      <MessageFeed
        messages={detail?.messages ?? []} threadId={selectedId} meUserId={props.meUserId}
        highlightMessageId={props.targetMessageId} scrollNonce={props.scrollNonce} totalPosts={detail?.total_posts}
        hasMoreAfter={detail?.has_more_after} onLoadAfter={props.onLoadAfter}
        hasMoreBefore={detail?.has_more_before} loadingMore={props.loadingMore} canMarkReply={props.canMarkReply}
        pinned={Boolean(selectedThread?.pinned)} threadStatus={props.threadStatus} onTriageThread={props.onTriage}
        onConnectMm={props.onConnectMm} onMarkAnswered={() => props.onTriage('answered')}
        onMarkNoReply={() => props.onTriage('no_reply_needed')} onLoadMore={props.onLoadMore}
        onReplyToPost={(post) => {
          if (!selectedId) return;
          setReplyTarget({ postId: post.id, threadId: selectedId, author: resolveBotIdentity(post).isBot ? resolveBotIdentity(post).name : post.author, excerpt: post.text.slice(0, 80) });
          focusComposerInput();
        }}
        mentionContext={props.mentionContext} onNotice={props.onNotice} onScrolledChange={setFeedScrolled}
      />
      <div ref={sentinel} style={{ minHeight: 1 }} className="feed-load-after" data-testid="feed-load-after-sentinel" role="status">{detail?.has_more_after && props.loadingMore ? 'Загрузка…' : null}</div>
      {selectedId && <DraftComposer threadId={selectedId} mmUrl={props.mmUrl} disabled={false} sendDisabled={props.mmConnected === false} replyTarget={replyTarget} onClearReplyTarget={() => setReplyTarget(null)} onSent={props.onSent} />}
    </>
  );
}
