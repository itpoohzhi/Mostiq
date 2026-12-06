import type { ThreadMessage } from '../api/types';
import { resolveBotIdentity } from './botIdentity';
import { resolveSelf, type SelfState } from './isSelf';
import { extractReplyQuote, type ReplyQuote } from './replyQuote';

export type FeedGroupPosition = 'single' | 'first' | 'middle' | 'last';
export type { ReplyQuote, SelfState };

export const DEFAULT_GROUP_WINDOW_MS = 120_000;

export interface GroupedFeedItem {
  id: string;
  message: ThreadMessage;
  self: SelfState;
  groupPosition: FeedGroupPosition;
  position: FeedGroupPosition;
  isDayStart: boolean;
  quote: ReplyQuote | null;
}

interface PendingEntry {
  message: ThreadMessage;
  key: string;
  self: SelfState;
  dayKey: string;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function localDayKey(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** Канонический ключ автора: бот — `bot:${name}|${icon}` (§6.1); иначе user_id, затем author. */
export function authorKey(message: ThreadMessage): string {
  const bot = resolveBotIdentity(message);
  if (bot.isBot) return `bot:${bot.name}|${bot.iconUrl ?? ''}`;
  const userId = text(message.user_id);
  if (userId) return `u:${userId}`;
  const author = text(message.author);
  return author ? `a:${author}` : '';
}

function sameGroup(previous: PendingEntry, current: PendingEntry, windowMs: number, channelFeed: boolean): boolean {
  if (previous.self !== current.self) return false;
  if (!previous.key || previous.key !== current.key) return false;
  if (previous.dayKey && current.dayKey && previous.dayKey !== current.dayKey) return false;
  if (channelFeed && (text(previous.message.root_id) || text(current.message.root_id))) {
    if (text(previous.message.root_id) !== text(current.message.root_id)) return false;
  }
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
  windowMs = DEFAULT_GROUP_WINDOW_MS,
  minSize = 2,
  channelFeed = false,
): GroupedFeedItem[] {
  const byId = indexById(messages);
  const groups: PendingEntry[][] = [];
  let prevDay = '';
  const dayStarts = new Set<string>();
  for (const message of messages) {
    const dayKey = localDayKey(message.ts);
    if (prevDay && dayKey && prevDay !== dayKey) dayStarts.add(message.id);
    if (dayKey) prevDay = dayKey;
    const entry: PendingEntry = { message, key: authorKey(message), self: resolveSelf(message, meUserId), dayKey };
    const group = groups[groups.length - 1];
    const previous = group?.[group.length - 1];
    if (previous && group && sameGroup(previous, entry, windowMs, channelFeed)) group.push(entry);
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
      isDayStart: dayStarts.has(message.id),
      quote: extractReplyQuote(message, byId),
    };
  }));
}
