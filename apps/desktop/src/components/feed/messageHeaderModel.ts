import { displayAuthorLabel } from '../../lib/displayLabel';
import type { FeedGroupPosition } from '../../lib/feedGrouping';
import type { SelfState } from '../../lib/isSelf';

export interface MessageIdentView {
  label: string;
  isContinuation: boolean;
  showSelfPill: boolean;
}

/** Resolves single-line message header identity without empty continuation rows. */
export function resolveMessageIdent(
  author: string,
  self: SelfState,
  groupPosition: FeedGroupPosition,
): MessageIdentView {
  const isContinuation = groupPosition === 'middle' || groupPosition === 'last';
  const cleanAuthor = displayAuthorLabel(author);
  if (self === true) {
    return {
      label: isContinuation ? 'Вы' : cleanAuthor,
      isContinuation,
      showSelfPill: !isContinuation,
    };
  }
  return {
    label: cleanAuthor || 'Участник',
    isContinuation,
    showSelfPill: false,
  };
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
