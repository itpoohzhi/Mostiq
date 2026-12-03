import { memo, type ReactNode } from 'react';
import type { MentionInteraction, ThreadMessage } from '../../api/types';
import type { FeedGroupPosition } from '../../lib/feedGrouping';
import type { SelfState } from '../../lib/isSelf';
import { AuthorChip } from './AuthorChip';
import { MessageBody } from './MessageBody';
import { ReactionBar } from './ReactionBar';
import { ReplyQuote, type ReplyQuoteData } from './ReplyQuote';
import {
  authorSlot, buildBubbleClassName, formatTime, formatTimeMeta, resolveMessageIdent, selfDataValue,
} from './messageHeaderModel';
import { useReactionsContext } from './useReactions';

export { formatTime, formatTimeMeta };
export type MessageGroupPosition = FeedGroupPosition;

export interface MessageBubbleProps {
  message: ThreadMessage;
  self?: SelfState;
  highlighted?: boolean;
  groupPosition?: MessageGroupPosition;
  replyQuote?: ReplyQuoteData | null;
  hasMoreBefore?: boolean;
  loadingMore?: boolean;
  onJumpToMessage?: (targetId: string) => void;
  onLoadMore?: () => void;
  quoteSlot?: ReactNode;
  actionsSlot?: ReactNode;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
  reactionPickerOpen?: boolean;
  onCloseReactionPicker?: () => void;
}

function resolveQuoteNode(props: Pick<MessageBubbleProps, 'quoteSlot' | 'replyQuote' | 'hasMoreBefore' | 'loadingMore' | 'onJumpToMessage' | 'onLoadMore'>): ReactNode {
  if (props.quoteSlot !== undefined) return props.quoteSlot;
  if (!props.replyQuote) return null;
  return (
    <ReplyQuote
      quote={props.replyQuote}
      hasMoreBefore={props.hasMoreBefore}
      loadingMore={props.loadingMore}
      onJumpToMessage={props.onJumpToMessage}
      onLoadMore={props.onLoadMore}
    />
  );
}

export const MessageBubble = memo(function MessageBubble(props: MessageBubbleProps) {
  const {
    message, self = null, highlighted = false, groupPosition = 'single', actionsSlot,
    mentionContext, onNotice, reactionPickerOpen = false, onCloseReactionPicker,
  } = props;
  const reactionsCtx = useReactionsContext();
  const reactions = reactionsCtx.byPostId[message.id] ?? message.reactions ?? [];
  const time = formatTimeMeta(message.ts);
  const className = buildBubbleClassName(self, highlighted, groupPosition);
  const slot = authorSlot(message.user_id, message.author);
  const ident = resolveMessageIdent(message.author, self, groupPosition);
  const quoteNode = resolveQuoteNode(props);
  const bodyClass = [
    'message-body-wrap',
    quoteNode ? 'message-body-wrap--quoted' : '',
    !ident.isContinuation ? 'message-body-wrap--meta' : '',
  ].filter(Boolean).join(' ');

  return (
    <article
      className={className}
      data-message-id={message.id}
      data-highlighted={highlighted ? 'true' : undefined}
      data-self={selfDataValue(self)}
      data-group-position={groupPosition}
      data-author-slot={slot}
    >
      <header className="message-header">
        <span className="message-ident">
          {ident.showSelfPill ? (
            <>
              <span className="me-pill" data-testid="msg-self-badge" aria-label="Отправлено из вашей сессии">✓✓ Вы</span>
              <AuthorChip label={ident.label} userId={message.user_id} className="message-author" isStrong mentionContext={mentionContext} onNotice={onNotice} />
            </>
          ) : ident.isContinuation ? (
            <AuthorChip label={ident.label} userId={message.user_id} className="message-author message-author--continuation" testId="msg-continuation-author" mentionContext={mentionContext} onNotice={onNotice} />
          ) : (
            <AuthorChip label={ident.label} userId={message.user_id} className="message-author" style={{ color: `var(--author-${slot})` }} isStrong mentionContext={mentionContext} onNotice={onNotice} />
          )}
        </span>
        <span className="message-meta-right">
          <time className="muted-text msg-time tabular-nums" dateTime={time.iso} title={time.full}>{time.short}</time>
          {actionsSlot}
        </span>
      </header>
      {quoteNode}
      <div className={bodyClass}>
        <MessageBody text={message.text} mentionContext={mentionContext} onNotice={onNotice} />
      </div>
      <ReactionBar
        postId={message.id}
        reactions={reactions}
        pendingKeys={reactionsCtx.pendingKeys}
        pickerOpen={reactionPickerOpen}
        onClosePicker={onCloseReactionPicker}
        onToggle={(pid, emoji) => void reactionsCtx.toggleReaction(pid, emoji, reactions)}
      />
    </article>
  );
});
