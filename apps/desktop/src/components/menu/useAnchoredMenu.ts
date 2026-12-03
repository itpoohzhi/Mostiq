import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { popoverManager, type PopoverCloseReason, type PopoverRole } from './popoverManager';

export const MIN_VIEWPORT_PADDING = 8;
export const DEFAULT_MENU_OFFSET = 4;
export const DEFAULT_MAX_HEIGHT_RATIO = 0.72;
export const DEFAULT_MAX_MENU_WIDTH = 320;

export type MenuPlacement = 'bottom-end' | 'bottom-start' | 'top-end' | 'top-start' | 'right-start' | 'left-start';
export interface RectLike { top: number; left: number; right: number; bottom: number; width: number; height: number; }
export interface SizeLike { width: number; height: number; }
export interface AnchoredPosition { top: number; left: number; maxHeight: number; maxWidth: number; placement: MenuPlacement; flippedX: boolean; flippedY: boolean; }
export interface ComputeAnchoredPositionInput {
  triggerRect: RectLike; menuSize: SizeLike; viewport: SizeLike;
  placement?: MenuPlacement; offset?: number; viewportPadding?: number; maxHeightRatio?: number;
}
export interface UseAnchoredMenuOptions {
  open: boolean; onClose: (reason: PopoverCloseReason) => void;
  triggerRef?: RefObject<HTMLElement | null>; anchorRect?: RectLike | null;
  anchorMode?: 'trigger' | 'point';
  placement?: MenuPlacement; offset?: number; viewportPadding?: number; maxHeightRatio?: number;
  parentId?: string | null; role?: PopoverRole; postId?: string | null; rowKey?: string | null;
  ownerScrollRef?: RefObject<HTMLElement | null>; closeOnResize?: boolean; id?: string;
}
export interface UseAnchoredMenuResult {
  id: string; portalTarget: HTMLElement | null; menuRef: (node: HTMLElement | null) => void;
  position: AnchoredPosition; style: CSSProperties; reposition: () => void;
}

const DEFAULT_SIZE: SizeLike = { width: 220, height: 240 };
const FALLBACK_POS: AnchoredPosition = { top: 8, left: 8, maxHeight: 360, maxWidth: 320, placement: 'bottom-end', flippedX: false, flippedY: false };
const clamp = (v: number, min: number, max: number): number => Math.min(Math.max(v, min), Math.max(min, max));
const samePos = (a: AnchoredPosition, b: AnchoredPosition): boolean =>
  a.top === b.top && a.left === b.left && a.maxHeight === b.maxHeight && a.maxWidth === b.maxWidth && a.placement === b.placement;
const readViewport = (): SizeLike => ({ width: window.visualViewport?.width ?? window.innerWidth, height: window.visualViewport?.height ?? window.innerHeight });
const measureMenu = (el: HTMLElement | null): SizeLike => {
  if (!el) return DEFAULT_SIZE;
  const r = el.getBoundingClientRect();
  return { width: r.width || el.offsetWidth || DEFAULT_SIZE.width, height: r.height || el.offsetHeight || DEFAULT_SIZE.height };
};

function readPointConstraints(el: HTMLElement | null): { viewportPadding: number; maxHeightRatio: number } {
  if (typeof document === 'undefined') return { viewportPadding: 8, maxHeightRatio: 0.7 };
  const css = window.getComputedStyle(el ?? document.documentElement);
  const read = (name: string, fallback: number) => {
    const value = Number.parseFloat(css.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  };
  return { viewportPadding: read('--menu-viewport-pad', 8), maxHeightRatio: read('--menu-max-h-ratio', 0.7) };
}

function computeVertical(t: RectLike, m: SizeLike, v: SizeLike, placement: 'bottom-end' | 'bottom-start' | 'top-end' | 'top-start', offset: number, pad: number, ratioCap: number): AnchoredPosition {
  const [prefY, prefAlign] = placement.split('-') as ['bottom' | 'top', 'start' | 'end'];
  const spaceBelow = v.height - pad - (t.bottom + offset);
  const spaceAbove = t.top - offset - pad;
  const flipY = prefY === 'bottom' ? m.height > spaceBelow && spaceAbove > spaceBelow : m.height > spaceAbove && spaceBelow > spaceAbove;
  const sideY: 'bottom' | 'top' = flipY ? (prefY === 'bottom' ? 'top' : 'bottom') : prefY;
  const availY = sideY === 'bottom' ? spaceBelow : spaceAbove;
  const vpH = Math.max(0, v.height - pad * 2);
  const maxHeight = Math.max(0, Math.min(ratioCap, availY >= 96 ? availY : vpH, vpH));
  const effH = Math.min(m.height, maxHeight);
  const rawTop = sideY === 'bottom' ? t.bottom + offset : t.top - offset - effH;
  const maxWidth = Math.max(0, Math.min(DEFAULT_MAX_MENU_WIDTH, v.width - pad * 2));
  const effW = Math.min(m.width, maxWidth);
  const endLeft = t.right - effW;
  const flipX = prefAlign === 'end'
    ? endLeft < pad && v.width - pad - t.left > t.right - pad
    : t.left + effW > v.width - pad && t.right - pad > v.width - pad - t.left;
  const align: 'start' | 'end' = flipX ? (prefAlign === 'end' ? 'start' : 'end') : prefAlign;
  const rawLeft = align === 'end' ? endLeft : t.left;
  return {
    top: Math.round(clamp(rawTop, pad, v.height - pad - effH)), left: Math.round(clamp(rawLeft, pad, v.width - pad - effW)),
    maxHeight: Math.floor(maxHeight), maxWidth: Math.floor(maxWidth), placement: `${sideY}-${align}`, flippedX: flipX, flippedY: flipY,
  };
}

function computeHorizontal(t: RectLike, m: SizeLike, v: SizeLike, placement: 'right-start' | 'left-start', offset: number, pad: number, ratioCap: number): AnchoredPosition {
  const prefX = placement === 'right-start' ? 'right' : 'left';
  const spaceRight = v.width - pad - (t.right + offset);
  const spaceLeft = t.left - offset - pad;
  const flipX = prefX === 'right' ? m.width > spaceRight && spaceLeft > spaceRight : m.width > spaceLeft && spaceRight > spaceLeft;
  const sideX: 'right' | 'left' = flipX ? (prefX === 'right' ? 'left' : 'right') : prefX;
  const maxWidth = Math.max(0, Math.min(DEFAULT_MAX_MENU_WIDTH, v.width - pad * 2));
  const maxHeight = Math.max(0, Math.min(ratioCap, v.height - pad * 2));
  const effW = Math.min(m.width, maxWidth);
  const effH = Math.min(m.height, maxHeight);
  const rawLeft = sideX === 'right' ? t.right + offset : t.left - offset - effW;
  const flipY = t.top + effH > v.height - pad && t.bottom - effH >= pad;
  return {
    top: Math.round(clamp(flipY ? t.bottom - effH : t.top, pad, v.height - pad - effH)),
    left: Math.round(clamp(rawLeft, pad, v.width - pad - effW)),
    maxHeight: Math.floor(maxHeight), maxWidth: Math.floor(maxWidth), placement: `${sideX}-start`, flippedX: flipX, flippedY: flipY,
  };
}

export function computeAnchoredPosition(input: ComputeAnchoredPositionInput): AnchoredPosition {
  const pad = Math.max(MIN_VIEWPORT_PADDING, input.viewportPadding ?? MIN_VIEWPORT_PADDING);
  const offset = input.offset ?? DEFAULT_MENU_OFFSET;
  const placement = input.placement ?? 'bottom-end';
  const ratioCap = Math.floor(input.viewport.height * (input.maxHeightRatio ?? DEFAULT_MAX_HEIGHT_RATIO));
  return placement === 'right-start' || placement === 'left-start'
    ? computeHorizontal(input.triggerRect, input.menuSize, input.viewport, placement, offset, pad, ratioCap)
    : computeVertical(input.triggerRect, input.menuSize, input.viewport, placement, offset, pad, ratioCap);
}

export function useAnchoredMenu(options: UseAnchoredMenuOptions): UseAnchoredMenuResult {
  const autoId = useId();
  const id = options.id ?? `mostiq-menu-${autoId}`;
  const menuElRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(options.onClose);
  onCloseRef.current = options.onClose;
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [menuEl, setMenuEl] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<AnchoredPosition>(FALLBACK_POS);

  const reposition = useCallback(() => {
    if (!options.open || typeof window === 'undefined') return;
    const point = options.anchorMode === 'point';
    const triggerEl = options.triggerRef?.current ?? null;
    if (!point && options.triggerRef && triggerEl && !triggerEl.isConnected) { popoverManager.close(id, 'detach', { restoreFocus: true }); return; }
    const rect = point && options.anchorRect ? options.anchorRect : triggerEl?.getBoundingClientRect() ?? options.anchorRect;
    if (!rect) return;
    const constraints = point ? readPointConstraints(menuElRef.current) : null;
    const next = computeAnchoredPosition({
      triggerRect: rect, menuSize: measureMenu(menuElRef.current), viewport: readViewport(),
      placement: point ? options.placement ?? 'bottom-start' : options.placement,
      offset: options.offset,
      viewportPadding: options.viewportPadding ?? constraints?.viewportPadding,
      maxHeightRatio: options.maxHeightRatio ?? constraints?.maxHeightRatio,
    });
    setPosition((prev) => (samePos(prev, next) ? prev : next));
  }, [id, options.open, options.anchorMode, options.triggerRef, options.anchorRect, options.placement, options.offset, options.viewportPadding, options.maxHeightRatio]);

  const menuRef = useCallback((node: HTMLElement | null) => {
    menuElRef.current = node;
    setMenuEl((prev) => (prev === node ? prev : node));
    if (node) reposition();
  }, [reposition]);

  useLayoutEffect(() => {
    if (!options.open || typeof document === 'undefined') { setPortalTarget(null); return; }
    setPortalTarget(popoverManager.ensureLayer(document));
    return popoverManager.open({
      id, parentId: options.parentId, role: options.role, triggerEl: options.triggerRef?.current ?? null,
      getSurfaceEl: () => menuElRef.current, ownerScrollEl: options.ownerScrollRef?.current ?? null,
      postId: options.postId, rowKey: options.rowKey, onClose: (reason) => onCloseRef.current(reason),
    });
  }, [id, options.open, options.parentId, options.role, options.triggerRef, options.ownerScrollRef, options.postId, options.rowKey]);

  useEffect(() => {
    if (!options.open || options.anchorMode !== 'point' || typeof window === 'undefined') return;
    const owner = options.ownerScrollRef?.current ?? null;
    const close = () => { popoverManager.close(id, 'scroll'); };
    owner?.addEventListener('scroll', close);
    window.addEventListener('scroll', close);
    return () => { owner?.removeEventListener('scroll', close); window.removeEventListener('scroll', close); };
  }, [id, options.open, options.anchorMode, options.ownerScrollRef]);

  useEffect(() => {
    if (!options.open || typeof window === 'undefined') return;
    reposition();
    let rafId = 0;
    const schedule = () => { if (!rafId) rafId = window.requestAnimationFrame(() => { rafId = 0; reposition(); }); };
    const onResize = () => { if (options.closeOnResize !== false) popoverManager.close(id, 'resize'); else schedule(); };
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    if (ro && options.triggerRef?.current) ro.observe(options.triggerRef.current);
    if (ro && menuEl) ro.observe(menuEl);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [id, options.open, options.closeOnResize, options.triggerRef, menuEl, reposition]);

  const style = useMemo<CSSProperties>(() => ({
    position: 'fixed', top: `${position.top}px`, left: `${position.left}px`,
    maxHeight: `${position.maxHeight}px`, maxWidth: `${position.maxWidth}px`,
    overflowY: 'auto', overscrollBehavior: 'contain',
    zIndex: options.role === 'submenu' || options.parentId ? 'var(--z-submenu)' : 'var(--z-menu)',
  }), [position, options.role, options.parentId]);

  return { id, portalTarget, menuRef, position, style, reposition };
}
