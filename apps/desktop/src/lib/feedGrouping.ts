import type { ThreadMessage } from '../api/types';
import { resolveSelf, type SelfState } from './isSelf';

export type FeedGroupPosition = 'single' | 'first' | 'middle' | 'last';

export interface GroupedFeedItem {
  message: ThreadMessage;
  position: FeedGroupPosition;
  self: SelfState;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Общий id обязателен; author используется только при отсутствии обоих id. */
function sameAuthor(previous: ThreadMessage, current: ThreadMessage): boolean {
  const previousId = text(previous.user_id);
  const currentId = text(current.user_id);
  if (previousId || currentId) return Boolean(previousId && currentId && previousId === currentId);
  const previousAuthor = text(previous.author);
  return Boolean(previousAuthor && previousAuthor === text(current.author));
}

function sameGroup(
  previous: ThreadMessage,
  current: ThreadMessage,
  previousSelf: SelfState,
  currentSelf: SelfState,
  windowMs: number,
): boolean {
  return previousSelf === currentSelf && sameAuthor(previous, current) &&
    Number.isFinite(previous.ts) && Number.isFinite(current.ts) &&
    Math.abs(current.ts - previous.ts) <= windowMs;
}

function position(group: ThreadMessage[], index: number): FeedGroupPosition {
  if (group.length === 1) return 'single';
  if (index === 0) return 'first';
  return index === group.length - 1 ? 'last' : 'middle';
}

/** Возвращает каждое сообщение: группировка лишь визуальная, без коллапса. */
export function buildGroupedFeed(
  messages: readonly ThreadMessage[],
  meUserId?: string | null,
  windowMs = 120000,
): GroupedFeedItem[] {
  const groups: ThreadMessage[][] = [];
  const selfByMessage = new Map<ThreadMessage, SelfState>();
  for (const message of messages) {
    const self = resolveSelf(message, meUserId);
    selfByMessage.set(message, self);
    const group = groups[groups.length - 1];
    const previous = group?.[group.length - 1];
    if (previous && group && sameGroup(previous, message, selfByMessage.get(previous) ?? null, self, windowMs)) {
      group.push(message);
    } else {
      groups.push([message]);
    }
  }
  return groups.flatMap((group) => group.map((message, index) => ({
    message,
    position: position(group, index),
    self: selfByMessage.get(message) ?? null,
  })));
}
