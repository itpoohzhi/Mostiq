import type { ThreadMessage } from '../api/types';
import { resolveSelf, type SelfState } from './isSelf';
import { extractReplyQuote, type ReplyQuote } from './replyQuote';

export type FeedGroupPosition = 'single' | 'first' | 'middle' | 'last';
export type { ReplyQuote, SelfState };

export interface GroupedFeedItem {
  id: string;
  message: ThreadMessage;
  self: SelfState;
  groupPosition: FeedGroupPosition;
  position: FeedGroupPosition;
  quote: ReplyQuote | null;
}

interface PendingEntry {
  message: ThreadMessage;
  key: string;
  self: SelfState;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Канонический ключ автора: user_id имеет приоритет; author используется только без user_id. */
export function authorKey(message: ThreadMessage): string {
  const userId = text(message.user_id);
  if (userId) return `u:${userId}`;
  const author = text(message.author);
  return author ? `a:${author}` : '';
}

function sameGroup(previous: PendingEntry, current: PendingEntry, windowMs: number): boolean {
  if (previous.self !== current.self) return false;
  if (!previous.key || previous.key !== current.key) return false;
  if (!Number.isFinite(previous.message.ts) || !Number.isFinite(current.message.ts)) return false;
  return Math.abs(current.message.ts - previous.message.ts) <= windowMs;
}

function resolveGroupPosition(length: number, index: number, minSize: number): FeedGroupPosition {
  if (length < Math.max(2, minSize)) return 'single';
  if (index === 0) return 'first';
  return index === length - 1 ? 'last' : 'middle';
}

function indexById(messages: readonly ThreadMessage[]): Map<string, ThreadMessage> {
  const byId = new Map<string, ThreadMessage>();
  for (const message of messages) {
    const id = text(message.id);
    if (id) byId.set(id, message);
  }
  return byId;
}

/** Возвращает элемент для каждого сообщения (minSize=2): визуальная группировка без аккордеона. */
export function buildGroupedFeed(
  messages: readonly ThreadMessage[],
  meUserId?: string | null,
  windowMs = 120000,
  minSize = 2,
): GroupedFeedItem[] {
  const byId = indexById(messages);
  const groups: PendingEntry[][] = [];
  for (const message of messages) {
    const entry: PendingEntry = { message, key: authorKey(message), self: resolveSelf(message, meUserId) };
    const group = groups[groups.length - 1];
    const previous = group?.[group.length - 1];
    if (previous && group && sameGroup(previous, entry, windowMs)) group.push(entry);
    else groups.push([entry]);
  }
  return groups.flatMap((group) => group.map(({ message, self }, index) => {
    const groupPosition = resolveGroupPosition(group.length, index, minSize);
    return {
      id: message.id,
      message,
      self,
      groupPosition,
      position: groupPosition,
      quote: extractReplyQuote(message, byId),
    };
  }));
}
