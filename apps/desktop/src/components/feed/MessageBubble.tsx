import { memo, useState, type ReactNode } from 'react';
import type { MentionInteraction, ThreadMessage } from '../../api/types';
import type { CustomStatusDto, PresenceStatus } from '../../api/types-presence';
import { CustomStatusEmoji } from '../status/CustomStatusEmoji';
import type { FeedGroupPosition } from '../../lib/feedGrouping';
import type { SelfState } from '../../lib/isSelf';
import { resolveBotIdentity } from '../../lib/botIdentity';
import { isAlertLikeText } from '../../lib/alertText';
import { AttachmentPlaceholder } from './AttachmentPlaceholder';
import { AuthorIdent } from './AuthorIdent';
import { BotHeader } from './BotHeader';
import { ExpandableBody, isLongAlertFallback } from './ExpandableBody';
import { BotCollapseBanner, MAX_EXPANDED_BOT_ITEMS } from './FeedExtras';
import { getVisibleAttachments, MessageAttachments } from './MessageAttachments';
import { MessageBody } from './MessageBody';
import { PermalinkPreviewList } from './PermalinkPreviewCard';
import { ReactionBar } from './ReactionBar';
import { ReplyQuote, type ReplyQuoteData } from './ReplyQuote';
import { ThreadParticipantsStack } from './ThreadParticipantsStack';
import {
  authorSlot, buildBubbleClassName, formatTime, formatTimeMeta, resolveMessageHeader, selfDataValue,
} from './messageHeaderModel';
import { useReactionsContext } from './useReactions';
import { useExplicitMessageLayout, useMessageLayout } from '../../hooks/useMessageLayout';
import { resolvePostContext } from '../../api/channelFeed';
import { isInteractiveTarget, shouldIgnoreMessageClick } from './messageClickGuard';
import { openThreadForPost } from './openThreadForPost';

export { formatTime, formatTimeMeta };
export type MessageGroupPosition = FeedGroupPosition;

export interface MessageBubbleProps {
  channelBadge?: { label: string; channelId: string; isDm?: boolean; onOpenChannel?: (channelId: string) => void };
  message: ThreadMessage;
  self?: SelfState;
  highlighted?: boolean;
  groupPosition?: MessageGroupPosition;
  previousMessage?: ThreadMessage | null;
  groupWindowMs?: number;
  presence?: PresenceStatus;
  customStatus?: CustomStatusDto | null;
  replyQuote?: ReplyQuoteData | null;
  /** @deprecated UX v5 REQ-02: автоподгрузка истории, кнопки больше не рендерятся. */
  hasMoreBefore?: boolean;
  /** @deprecated UX v5 REQ-02 */
  loadingMore?: boolean;
  onJumpToMessage?: (targetId: string) => void;
  /** @deprecated UX v5 REQ-02 */
  onLoadMore?: () => void;
  quoteSlot?: ReactNode;
  actionsSlot?: ReactNode;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
  reactionPickerOpen?: boolean;
  onCloseReactionPicker?: () => void;
  onOpenThread?: (threadId: string, focusPostId?: string) => void;
  channelFeed?: boolean;
}

type Attachments = NonNullable<ThreadMessage['webhook']>['attachments'];

function resolveAttachments(message: ThreadMessage): Attachments {
  if (message.webhook?.attachments?.length) return message.webhook.attachments;
  return Array.isArray(message.props?.attachments) ? (message.props.attachments as Attachments) : undefined;
}

/** Пост без текста, вложений, файлов и свёрнутых повторов не рендерится (ux-contracts §7.2). */
function isEmptyPost(message: ThreadMessage, attachments: Attachments, isEmptyAttachment: boolean): boolean {
  return !message.text?.trim() && !attachments?.length && !message.file_ids?.length
    && !((message.collapsed_count ?? 0) > 1) && !isEmptyAttachment;
}

function resolveQuoteNode(props: Pick<MessageBubbleProps, 'quoteSlot' | 'replyQuote' | 'onJumpToMessage'>): ReactNode {
  if (props.quoteSlot !== undefined) return props.quoteSlot;
  if (!props.replyQuote) return null;
  return <ReplyQuote quote={props.replyQuote} onJumpToMessage={props.onJumpToMessage} />;
}

export const MessageBubble = memo(function MessageBubble(props: MessageBubbleProps) {
  const {
    message, self = null, highlighted = false, groupPosition = 'single', actionsSlot,
    mentionContext, onNotice, reactionPickerOpen = false, onCloseReactionPicker,
    channelFeed = false, onOpenThread,
  } = props;
  const reactionsCtx = useReactionsContext();
  const layout = useMessageLayout();
  const explicitLayout = useExplicitMessageLayout();
  const isCompactLayout = layout === 'compact_slack';
  const [botExpanded, setBotExpanded] = useState(false);
  const reactions = reactionsCtx.byPostId[message.id] ?? message.reactions ?? [];
  const bot = resolveBotIdentity(message);
  const visibleAttachments = getVisibleAttachments(resolveAttachments(message));
  const time = formatTimeMeta(message.ts);
  const className = buildBubbleClassName(self, highlighted, groupPosition);
  const slot = authorSlot(message.user_id, message.author);
  const ident = resolveMessageHeader(message, self, groupPosition, props.previousMessage, props.groupWindowMs, channelFeed);
  const quoteNode = resolveQuoteNode(props);
  const bodyClass = [
    'message-body-wrap',
    quoteNode ? 'message-body-wrap--quoted' : '',
    !ident.isContinuation ? 'message-body-wrap--meta' : '',
  ].filter(Boolean).join(' ');
  const alertLike = bot.isBot || isAlertLikeText(message.text ?? '');
  const [bodyExpanded, setBodyExpanded] = useState(false);
  const [bodyOverflow, setBodyOverflow] = useState(() => alertLike && isLongAlertFallback(message.text ?? ''));
  const [bodyKey, setBodyKey] = useState(`${message.id}\u0000${message.text}`);
  const nextBodyKey = `${message.id}\u0000${message.text}`;
  if (bodyKey !== nextBodyKey) {
    // Другое сообщение/текст: сброс раскрытия и пересчёт фолбэка (замер в DOM уточнит).
    setBodyKey(nextBodyKey);
    setBodyExpanded(false);
    setBodyOverflow(alertLike && isLongAlertFallback(message.text ?? ''));
  }
  const showExpandToggle = bodyOverflow || bodyExpanded;
  const isBodyClamped = showExpandToggle && !bodyExpanded;
  const clickable = Boolean(channelFeed && onOpenThread);
  const openThread = () => {
    if (onOpenThread) void openThreadForPost(message, onOpenThread, resolvePostContext, onNotice);
  };
  const showInlineTime = explicitLayout === 'compact_slack' && isCompactLayout && ident.showTimestamp && !ident.isContinuation;
  const showFooterTime = ident.showTimestamp && !showInlineTime;
  const showThreadParticipants = Boolean(channelFeed && !props.channelBadge && (message.reply_count ?? 0) > 0 && message.id === (message.root_id || message.id));
  const hasFooterLeft = showThreadParticipants || Boolean(props.channelBadge) || showExpandToggle;
  const hasFooter = hasFooterLeft || showFooterTime;

  if (isEmptyPost(message, visibleAttachments, bot.isEmptyAttachment)) return null;

  return (
    <article
      className={className}
      data-message-id={message.id}
      data-highlighted={highlighted ? 'true' : undefined}
      data-self={selfDataValue(self)}
      data-layout={layout}
      data-group-position={groupPosition}
      data-author-slot={slot}
      data-bot={bot.isBot ? 'true' : undefined}
      data-continuation={ident.isContinuation ? 'true' : undefined}
      data-author-state={bot.isBot || ident.state === 'pending' ? undefined : ident.state}
      data-clickable={clickable ? 'true' : undefined}
      data-testid={clickable ? 'feed-row-open-thread' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={clickable ? 'Открыть тред' : undefined}
      onClick={clickable ? (event) => {
        if (!shouldIgnoreMessageClick(event)) openThread();
      } : undefined}
      onKeyDown={clickable ? (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (isInteractiveTarget(event.target)) return;
        event.preventDefault();
        openThread();
      } : undefined}
    >
      <header className="message-header" data-testid="message-header">
        <span className="message-ident">
          {bot.isBot && (ident.showAvatar || ident.showAuthor) ? (
            <BotHeader name={bot.name} iconUrl={bot.iconUrl} showAvatar={ident.showAvatar} compact={isCompactLayout} />
          ) : (
            <AuthorIdent
              message={message} label={ident.label} state={ident.state} slot={slot}
              showAvatar={ident.showAvatar} showAuthor={ident.showAuthor} showSelfPill={ident.showSelfPill}
              presence={props.presence} compact={isCompactLayout} mentionContext={mentionContext} onNotice={onNotice}
            />
          )}
          {ident.showCustomStatus && <CustomStatusEmoji customStatus={props.customStatus} />}
          {props.channelBadge && <button type="button" className="global-feed-channel" onClick={(event) => { event.stopPropagation(); props.channelBadge?.onOpenChannel?.(props.channelBadge.channelId); }}>
            {props.channelBadge.isDm ? `ЛС · ${props.channelBadge.label || 'Личная переписка'}` : `#${props.channelBadge.label}`}
          </button>}
          {showInlineTime && <time className="muted-text msg-time msg-time--inline tabular-nums" dateTime={time.iso} title={time.full}>{time.short}</time>}
        </span>
        <span className="message-meta-right">
          {ident.showActions && actionsSlot}
        </span>
      </header>
      {quoteNode}
      <div className={bodyClass}>
        {message.text?.trim() ? (
          <ExpandableBody
            text={message.text} alertLike={alertLike} expanded={bodyExpanded} clamped={isBodyClamped}
            onOverflowChange={setBodyOverflow} mentionContext={mentionContext} onNotice={onNotice}
          />
        ) : null}
        {bot.isEmptyAttachment && visibleAttachments.length === 0 ? <AttachmentPlaceholder /> : (
          <MessageAttachments attachments={visibleAttachments} mentionContext={mentionContext} onNotice={onNotice} />
        )}
        {message.collapsed_count && message.collapsed_count > 1 ? (
          <BotCollapseBanner collapsedCount={message.collapsed_count} expanded={botExpanded} onToggle={() => setBotExpanded((v) => !v)} />
        ) : null}
        {botExpanded && message.collapsed_items?.length ? (
          <div className="bot-collapsed-list" data-testid="bot-collapsed-list">
            {message.collapsed_items.slice(0, MAX_EXPANDED_BOT_ITEMS).map((sub) => (
              <div key={sub.id} className="bot-collapsed-item"><MessageBody text={sub.text} mentionContext={mentionContext} onNotice={onNotice} /></div>
            ))}
          </div>
        ) : null}
        {message.text?.includes('/pl/') ? <PermalinkPreviewList text={message.text} mentionContext={mentionContext} onNotice={onNotice} /> : null}
      </div>
      <ReactionBar
        postId={message.id}
        reactions={reactions}
        pendingKeys={reactionsCtx.pendingKeys}
        pickerOpen={reactionPickerOpen}
        onClosePicker={onCloseReactionPicker}
        onToggle={(pid, emoji) => void reactionsCtx.toggleReaction(pid, emoji, reactions)}
      />
      {hasFooter ? (
        <footer
          className="message-footer"
          data-testid="message-footer"
          style={{ display: 'flex', alignItems: 'center', justifyContent: hasFooterLeft ? 'space-between' : 'flex-end', gap: 'var(--space-2)' }}
        >
          {hasFooterLeft ? (
            <span className="message-footer__left" style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
              {showThreadParticipants && (
                <ThreadParticipantsStack participants={message.thread_participants} replyCount={message.reply_count ?? 0} onOpenThread={openThread} />
              )}
              {props.channelBadge && <button type="button" className="global-feed-open-link" onClick={(event) => { event.stopPropagation(); openThread(); }}>{message.reply_count ? `Открыть тред / ответы (${message.reply_count})` : 'Открыть в канале'}</button>}
              {showExpandToggle && (
                <button
                  type="button"
                  className="message-expand-toggle"
                  data-testid="message-expand-toggle"
                  aria-expanded={bodyExpanded}
                  onClick={() => setBodyExpanded((v) => !v)}
                >
                  {bodyExpanded ? 'Свернуть' : 'Показать полностью'}
                </button>
              )}
            </span>
          ) : null}
          {showFooterTime && <time className="muted-text msg-time tabular-nums" dateTime={time.iso} title={time.full}>{time.short}</time>}
        </footer>
      ) : null}
    </article>
  );
});
