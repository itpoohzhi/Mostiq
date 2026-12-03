import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { VirtualItem } from '@tanstack/react-virtual';
import type { GroupedFeedItem } from '../../lib/feedGrouping';

export function formatFeedDayLabel(ts: number): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return '';
  const nowYear = new Date().getFullYear();
  return date.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== nowYear ? { year: 'numeric' } : {}),
  });
}

function dayKeyOf(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

export interface StickyDayState {
  label: string;
  visible: boolean;
  onScroll: () => void;
}

export function useStickyFeedDay(
  scrollRef: RefObject<HTMLDivElement | null>,
  items: readonly GroupedFeedItem[],
  virtualItems: readonly VirtualItem[],
): StickyDayState {
  const [scrollTop, setScrollTop] = useState(0);

  const onScroll = useCallback(() => {
    const top = scrollRef.current?.scrollTop ?? 0;
    setScrollTop(top);
  }, [scrollRef]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
  }, [scrollRef, items.length, virtualItems.length]);

  if (items.length === 0) return { label: '', visible: false, onScroll };

  const threshold = scrollTop + 26;
  const topVRow = virtualItems.find((v) => v.end > threshold) ?? virtualItems[0];
  const topIndex = topVRow ? topVRow.index : 0;
  const topItem = items[topIndex] ?? items[0];
  const label = topItem ? formatFeedDayLabel(topItem.message.ts) : '';

  const sepVisibleNearTop = topVRow
    ? (topIndex === 0 || Boolean(topItem?.isDayStart)) && topVRow.start >= scrollTop - 4
    : scrollTop <= 16;

  const activeDay = topItem ? dayKeyOf(topItem.message.ts) : '';
  const visible = Boolean(label) && Boolean(activeDay) && (scrollTop > 16 || !sepVisibleNearTop);

  return { label, visible, onScroll };
}
