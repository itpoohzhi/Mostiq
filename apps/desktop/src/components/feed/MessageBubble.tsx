import { memo, type ReactNode } from 'react';
import type { MentionInteraction, ThreadMessage } from '../../api/types';
import type { FeedGroupPosition } from '../../lib/feedGrouping';
import type { SelfState } from '../../lib/isSelf';
import { MessageBody } from './MessageBody';
import { ReactionBar } from './ReactionBar';
import { ReplyQuote, type ReplyQuoteData } from './ReplyQuote';
import { resolveMessageIdent } from './messageHeaderModel';
import { useReactionsContext } from './useReactions';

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
  /** AD-005: единый DTO интерактива @упоминаний (рендер строго внутри <p>, вне <button>). */
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
  onOpenReactionPicker?: (postId: string) => void;
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function formatTimeMeta(ts: number): { short: string; iso: string; full: string } {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return { short: '', iso: '', full: '' };
  return {
    short: date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    iso: date.toISOString(),
    full: date.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
}

function authorSlot(userId?: string, author?: string): number {
  const value = (userId ?? author ?? '').trim();
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(index)) >>> 0;
  }
  return (hash % 8) + 1;
}

function selfDataValue(self: SelfState): 'true' | 'false' | 'unknown' {
  return self === null ? 'unknown' : (String(self) as 'true' | 'false');
}

function buildBubbleClassName(
  self: SelfState,
  highlighted: boolean,
  groupPosition: MessageGroupPosition,
): string {
  return [
    'message',
    self === true ? 'message-mine' : 'message-other',
    `message-group-${groupPosition}`,
    highlighted ? 'message-highlighted' : '',
  ].filter(Boolean).join(' ');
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
    mentionContext, onNotice, onOpenReactionPicker,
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
              <strong className="message-author">{ident.label}</strong>
            </>
          ) : ident.isContinuation ? (
            <span className="message-author message-author--continuation" data-testid="msg-continuation-author">{ident.label}</span>
          ) : (
            <strong className="message-author" style={{ color: `var(--author-${slot})` }}>{ident.label}</strong>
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
      <ReactionBar postId={message.id} reactions={reactions} pendingKeys={reactionsCtx.pendingKeys} onToggle={(pid, emoji) => void reactionsCtx.toggleReaction(pid, emoji, reactions)} onOpenQuickAdd={onOpenReactionPicker} />
    </article>
  );
});
