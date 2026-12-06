import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import { popoverManager, restoreMenuFocus, type PopoverCloseReason } from './popoverManager';
import { MenuSurface, type MenuActionItem, type MenuItem, type MenuSeparatorItem } from './MenuSurface';
import { usePointAnchor } from './usePointAnchor';
import type { MenuPlacement } from './useAnchoredMenu';

export type { MenuActionItem, MenuItem, MenuSeparatorItem };
export type DotMenuItem = MenuItem | (Omit<MenuActionItem, 'children'> & { submenu?: readonly DotMenuItem[]; children?: readonly DotMenuItem[] });

function normalizeMenuItems(list: readonly DotMenuItem[]): MenuItem[] {
  return list.map((entry) => {
    if ('kind' in entry && entry.kind === 'separator') return entry;
    const sub = entry.children ?? (entry as { submenu?: readonly DotMenuItem[] }).submenu;
    return sub?.length ? { ...entry, children: normalizeMenuItems(sub) } : (entry as MenuActionItem);
  });
}

export interface DotMenuProps {
  items: readonly DotMenuItem[]; label: string; placement?: MenuPlacement;
  postId?: string | null; rowKey?: string | null; rowRef?: RefObject<HTMLElement | null>;
  ownerScrollRef?: RefObject<HTMLElement | null>; bindRowContextMenu?: boolean; disabled?: boolean;
  className?: string; menuClassName?: string; testId?: string; menuTestId?: string;
  triggerContent?: ReactNode; headerSlot?: ReactNode | ((ctx: { close: () => void }) => ReactNode);
  onOpenChange?: (open: boolean, reason?: PopoverCloseReason) => void;
}

const ROW_SELECTOR = '[data-row-key], [data-message-id], [data-post-id], .rail-row, .message, .feed-row';
const isContextMenuKey = (event: { key: string; shiftKey: boolean }): boolean =>
  event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10');

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable;
}

function DotsIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>;
}

export function DotMenu(props: DotMenuProps) {
  const {
    items, label, placement = 'bottom-end', postId = null, rowKey = null, rowRef, ownerScrollRef,
    bindRowContextMenu = true, disabled = false, className, menuClassName, testId, menuTestId,
    triggerContent, headerSlot, onOpenChange,
  } = props;
  const menuId = `mostiq-dot-menu-${useId()}`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const normalizedItems = useMemo(() => normalizeMenuItems(items), [items]);
  const itemsRef = useRef(normalizedItems);
  itemsRef.current = normalizedItems;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const [open, setOpen] = useState(false);
  const [initialFocus, setInitialFocus] = useState<'first' | 'last'>('first');
  const identityRef = useRef({ postId, rowKey });
  const { anchorMode, pointRect, openFromContextMenu, openFromTrigger } = usePointAnchor();

  const openMenu = useCallback((focus: 'first' | 'last' = 'first', point?: { x: number; y: number }) => {
    if (disabledRef.current || itemsRef.current.length === 0) return;
    if (point) openFromContextMenu(point.x, point.y); else openFromTrigger();
    setInitialFocus(focus);
    setOpen(true);
    onOpenChangeRef.current?.(true);
  }, [openFromContextMenu, openFromTrigger]);

  const handleClose = useCallback((reason: PopoverCloseReason) => {
    setOpen(false);
    onOpenChangeRef.current?.(false, reason);
  }, []);

  const closeFromTrigger = useCallback(() => {
    if (!popoverManager.close(menuId, 'programmatic', { restoreFocus: true })) {
      setOpen(false);
      onOpenChangeRef.current?.(false, 'programmatic');
      restoreMenuFocus({ triggerEl: triggerRef.current, postId, rowKey });
    }
  }, [menuId, postId, rowKey]);

  useEffect(() => {
    const prev = identityRef.current;
    identityRef.current = { postId, rowKey };
    if (open && (prev.postId !== postId || prev.rowKey !== rowKey)) popoverManager.close(menuId, 'programmatic', { restoreFocus: false });
  }, [open, menuId, postId, rowKey]);

  useEffect(() => {
    if (!bindRowContextMenu || disabled) return;
    const rowEl = rowRef?.current ?? triggerRef.current?.closest<HTMLElement>(ROW_SELECTOR) ?? null;
    if (!rowEl || rowEl === triggerRef.current) return;
    const onRowContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      const selected = typeof window !== 'undefined' ? window.getSelection()?.toString() : '';
      if (selected && selected.trim().length > 0) return;
      event.preventDefault(); event.stopPropagation();
      openMenu('first', { x: event.clientX, y: event.clientY });
    };
    const onRowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isContextMenuKey(event) || isEditableTarget(event.target)) return;
      event.preventDefault(); event.stopPropagation(); openMenu('first');
    };
    rowEl.addEventListener('contextmenu', onRowContextMenu);
    rowEl.addEventListener('keydown', onRowKeyDown);
    return () => { rowEl.removeEventListener('contextmenu', onRowContextMenu); rowEl.removeEventListener('keydown', onRowKeyDown); };
  }, [bindRowContextMenu, disabled, rowRef, openMenu]);

  const handleTriggerClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (open) closeFromTrigger(); else openMenu('first');
  };
  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || isContextMenuKey(event)) { event.preventDefault(); event.stopPropagation(); openMenu('first'); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); openMenu('last'); }
  };
  const handleTriggerContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (disabled || items.length === 0) return;
    event.preventDefault(); event.stopPropagation();
    openMenu('first', { x: event.clientX, y: event.clientY });
  };

  return (
    <>
      <button ref={triggerRef} type="button" className={className ? `dot-trigger ${className}` : 'dot-trigger'} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} aria-label={label} title={label} disabled={disabled} data-testid={testId} onClick={handleTriggerClick} onKeyDown={handleTriggerKeyDown} onContextMenu={handleTriggerContextMenu}>
        {triggerContent ?? <DotsIcon />}
      </button>
      <MenuSurface id={menuId} open={open} items={normalizedItems} label={label} triggerRef={triggerRef} anchorRect={pointRect} anchorMode={anchorMode} placement={anchorMode === 'point' ? undefined : placement} postId={postId} rowKey={rowKey} ownerScrollRef={ownerScrollRef} initialFocus={initialFocus} className={menuClassName} testId={menuTestId} headerSlot={typeof headerSlot === 'function' ? headerSlot({ close: closeFromTrigger }) : headerSlot} onClose={handleClose} />
    </>
  );
}
