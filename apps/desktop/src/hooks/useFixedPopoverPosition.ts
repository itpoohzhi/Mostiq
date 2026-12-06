import { useEffect, useState, type CSSProperties, type RefObject } from 'react';

// Фиксированное позиционирование поповера поверх любых overflow-контейнеров.
const MARGIN = 12;
const GAP = 6;
const MIN_WIDTH = 220;
const MAX_WIDTH = 480;
const MAX_HEIGHT = 320;
const MIN_HEIGHT = 120;

function computeStyle(trigger: HTMLElement | null, anchor: HTMLElement | null): CSSProperties | null {
  if (!trigger || typeof window === 'undefined') return null;
  const triggerRect = trigger.getBoundingClientRect();
  const anchorRect = (anchor ?? trigger).getBoundingClientRect();
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 860;
  const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, vw - 2 * MARGIN));
  // Правый край хоста (композер) важнее правого края узкой кнопки.
  const hostRight = anchorRect.width > 0 ? anchorRect.right : triggerRect.right;
  const left = Math.max(MARGIN, Math.min(hostRight - width, vw - MARGIN - width));
  const spaceAbove = triggerRect.top;
  const spaceBelow = vh - triggerRect.bottom;
  const openUp = spaceAbove >= Math.min(MAX_HEIGHT, vh / 2) || spaceAbove >= spaceBelow;
  const room = (openUp ? spaceAbove : spaceBelow) - GAP - MARGIN;
  const maxHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, room));
  const base: CSSProperties = { position: 'fixed', left, width, maxHeight };
  return openUp
    ? { ...base, bottom: vh - triggerRect.top + GAP, top: 'auto' }
    : { ...base, top: triggerRect.bottom + GAP, bottom: 'auto' };
}

export function useFixedPopoverPosition(
  open: boolean,
  triggerRef: RefObject<HTMLElement | null>,
  anchorRef: RefObject<HTMLElement | null>,
): CSSProperties | null {
  const [style, setStyle] = useState<CSSProperties | null>(null);

  useEffect(() => {
    if (!open) {
      setStyle(null);
      return;
    }
    const update = () => setStyle(computeStyle(triggerRef.current, anchorRef.current));
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, triggerRef, anchorRef]);

  return open ? style : null;
}

export default useFixedPopoverPosition;
