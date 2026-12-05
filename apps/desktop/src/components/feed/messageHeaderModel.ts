import { resolveAuthorDisplay, type AuthorState } from '../../lib/displayLabel';
import type { ThreadMessage } from '../../api/types';
import { buildGroupedFeed, DEFAULT_GROUP_WINDOW_MS, type FeedGroupPosition } from '../../lib/feedGrouping';
import type { SelfState } from '../../lib/isSelf';

export interface MessageIdentView {
  label: string;
  state: AuthorState;
  isContinuation: boolean;
  showSelfPill: boolean;
  showAuthor: boolean;
  showAvatar: boolean;
  showCustomStatus: boolean;
  showTimestamp: boolean;
  showActions: boolean;
}

/** Системные посты всегда начинают отдельную строку. */
function isSystemPost(message: ThreadMessage & { type?: string }): boolean {
  const type = message.type ?? message.props?.type;
  return typeof type === 'string' && type.startsWith('system_');
}

/** Использует тот же алгоритм и окно, что и группировка всей ленты. */
export function isMessageContinuation(
  message: ThreadMessage,
  previous: ThreadMessage | null | undefined,
  windowMs = DEFAULT_GROUP_WINDOW_MS,
  channelFeed = false,
): boolean {
  if (!previous || isSystemPost(message) || isSystemPost(previous)) return false;
  return buildGroupedFeed([previous, message], undefined, windowMs, undefined, channelFeed)[1].groupPosition === 'last';
}

/** Флаги угловых слотов; время и действия сохраняются у продолжений. */
export function resolveMessageIdent(
  message: Pick<ThreadMessage, 'author' | 'author_username' | 'hydrate_state' | 'user_id'>,
  self: SelfState,
  groupPosition: FeedGroupPosition,
  continuation = groupPosition === 'middle' || groupPosition === 'last',
): MessageIdentView {
  const isContinuation = continuation;
  const { label, state } = resolveAuthorDisplay({
    author: message.author, username: message.author_username, user_id: message.user_id, hydrate_state: message.hydrate_state,
  });
  return {
    label,
    state,
    isContinuation,
    showSelfPill: self === true && !isContinuation,
    showAuthor: !isContinuation,
    showAvatar: !isContinuation,
    showCustomStatus: !isContinuation,
    showTimestamp: true,
    showActions: true,
  };
}

export function resolveMessageHeader(
  message: ThreadMessage,
  self: SelfState,
  groupPosition: FeedGroupPosition,
  previous?: ThreadMessage | null,
  windowMs = DEFAULT_GROUP_WINDOW_MS,
  channelFeed = false,
): MessageIdentView {
  const continuation = previous === undefined
    ? !isSystemPost(message) && (groupPosition === 'middle' || groupPosition === 'last')
    : isMessageContinuation(message, previous, windowMs, channelFeed);
  return resolveMessageIdent(message, self, groupPosition, continuation);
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
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }),
  };
}

export function authorSlot(userId?: string, author?: string): number {
  const value = (userId ?? author ?? '').trim();
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(index)) >>> 0;
  }
  return (hash % 8) + 1;
}

export function selfDataValue(self: SelfState): 'true' | 'false' | 'unknown' {
  return self === null ? 'unknown' : (String(self) as 'true' | 'false');
}

export function buildBubbleClassName(self: SelfState, highlighted: boolean, groupPosition: FeedGroupPosition): string {
  return [
    'message',
    self === true ? 'message-mine' : 'message-other',
    `message-group-${groupPosition}`,
    highlighted ? 'message-highlighted' : '',
  ].filter(Boolean).join(' ');
}
