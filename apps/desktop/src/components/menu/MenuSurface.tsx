import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ensureMenuLayer, popoverManager, type PopoverCloseReason, type PopoverRole } from './popoverManager';
import { useAnchoredMenu, type MenuPlacement, type RectLike } from './useAnchoredMenu';
import { useMenuKeyboard } from './useMenuKeyboard';

export interface MenuSeparatorItem { kind: 'separator'; id: string; }
export interface MenuActionItem {
  kind?: 'item'; id: string; label: string; icon?: ReactNode; shortcut?: string; hint?: string;
  disabled?: boolean; reason?: string; nextStep?: string; checked?: boolean; selected?: boolean;
  keepOpen?: boolean; testId?: string; onSelect?: () => void; children?: readonly MenuItem[];
}
export type MenuItem = MenuActionItem | MenuSeparatorItem;
export interface MenuSurfaceProps {
  open: boolean; items: readonly MenuItem[]; onClose: (reason: PopoverCloseReason) => void; label: string;
  triggerRef?: RefObject<HTMLElement | null>; anchorRect?: RectLike | null; anchorMode?: 'trigger' | 'point';
  placement?: MenuPlacement; parentId?: string | null; rootMenuId?: string; role?: PopoverRole;
  postId?: string | null; rowKey?: string | null; ownerScrollRef?: RefObject<HTMLElement | null>;
  initialFocus?: 'first' | 'last'; autoFocus?: boolean; id?: string; className?: string; testId?: string;
  headerSlot?: ReactNode;
}

export const ensureMenuRoot = (doc: Document = document): HTMLElement => ensureMenuLayer(doc);
const isSeparator = (item: MenuItem): item is MenuSeparatorItem => item.kind === 'separator';

function formatHint(item: MenuActionItem): string | null {
  if (item.disabled) {
    const parts = [item.reason?.trim(), item.nextStep?.trim()].filter(Boolean);
    if (parts.length > 0) return parts.join(' — ');
  }
  return item.hint?.trim() || null;
}

export function MenuSurface(props: MenuSurfaceProps) {
  const { open, items, onClose, label, triggerRef, anchorRect, anchorMode = 'trigger', placement, parentId = null, rootMenuId, role, postId, rowKey, ownerScrollRef, initialFocus = 'first', autoFocus = true, className, testId, headerSlot } = props;
  const isSubmenu = role === 'submenu' || Boolean(parentId);
  const { id, portalTarget, menuRef, position, style } = useAnchoredMenu({
    open, onClose, triggerRef, anchorRect, anchorMode,
    placement: anchorMode === 'point' ? placement : placement ?? (isSubmenu ? 'right-start' : 'bottom-end'),
    parentId, role: role ?? (isSubmenu ? 'submenu' : 'menu'), postId, rowKey, ownerScrollRef, id: props.id,
  });
  const rootId = rootMenuId ?? id;
  const actionItems = useMemo(() => items.filter((entry): entry is MenuActionItem => !isSeparator(entry)), [items]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [subState, setSubState] = useState<{ itemId: string; anchorEl: HTMLElement; focusOnOpen: boolean } | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const subTriggerRef = useRef<HTMLElement | null>(null);

  const focusIndex = useCallback((idx: number) => { setActiveIdx(idx); itemRefs.current[idx]?.focus({ preventScroll: true }); }, []);
  const openSubmenu = useCallback((item: MenuActionItem, el: HTMLElement | null, focusOnOpen: boolean) => {
    if (item.disabled || !item.children?.length || !el) return;
    setSubState({ itemId: item.id, anchorEl: el, focusOnOpen });
  }, []);
  const activateItem = useCallback((item: MenuActionItem) => {
    if (item.disabled) return;
    if (!item.keepOpen && !popoverManager.close(rootId, 'programmatic', { restoreFocus: true })) onClose('programmatic');
    item.onSelect?.();
  }, [rootId, onClose]);

  useEffect(() => {
    itemRefs.current.length = actionItems.length;
    if (!open) { setSubState(null); return; }
    if (!autoFocus || actionItems.length === 0) return;
    const idx = initialFocus === 'last' ? actionItems.length - 1 : 0;
    setActiveIdx(idx);
    itemRefs.current[idx]?.focus({ preventScroll: true });
  }, [open, autoFocus, initialFocus, actionItems.length]);

  const handleItemClick = (item: MenuActionItem, idx: number, event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (item.disabled) { event.preventDefault(); return; }
    if (item.children?.length) { openSubmenu(item, itemRefs.current[idx] ?? event.currentTarget, true); return; }
    activateItem(item);
  };
  const handleKeyDown = useMenuKeyboard({
    id, rootId, isSubmenu, activeIdx, actionItems, itemRefs, onClose, focusIndex, openSubmenu, activateItem,
    clearSubmenu: () => setSubState(null),
  });

  if (!open) return null;
  const portalRoot = portalTarget ?? (typeof document !== 'undefined' ? ensureMenuRoot(document) : null);
  if (!portalRoot) return null;
  const activeSub = subState ? actionItems.find((entry) => entry.id === subState.itemId && !entry.disabled && entry.children?.length) ?? null : null;
  subTriggerRef.current = activeSub && subState ? subState.anchorEl : null;
  let actionCursor = -1;
  const surfaceClass = ['dot-menu', isSubmenu ? 'dot-menu--submenu' : '', className ?? ''].filter(Boolean).join(' ');

  return (
    <>
      {createPortal(
        <div id={id} ref={menuRef} role="menu" aria-label={label} className={surfaceClass} style={style} data-anchor={anchorMode} data-placement={position.placement} data-submenu={isSubmenu ? 'true' : undefined} data-testid={testId ?? (isSubmenu ? 'dot-submenu' : 'dot-menu')} onKeyDown={handleKeyDown}>
          {headerSlot != null ? <div className="dot-menu__header" data-testid="menu-header-slot" data-menu-header="true">{headerSlot}<div className="dot-menu__separator" role="separator" /></div> : null}
          <ul className="dot-menu__list" role="none">
            {items.map((entry) => {
              if (isSeparator(entry)) return <li key={entry.id} role="separator" className="dot-menu__separator" />;
              const idx = (actionCursor += 1), hasSub = Boolean(entry.children?.length), hint = formatHint(entry);
              return (
                <li key={entry.id} role="none">
                  <button ref={(el) => { itemRefs.current[idx] = el; }} type="button" role="menuitem" className="dot-menu__item" tabIndex={idx === activeIdx ? 0 : -1} aria-disabled={entry.disabled ? true : undefined} aria-haspopup={hasSub ? 'menu' : undefined} aria-expanded={hasSub ? Boolean(activeSub && activeSub.id === entry.id) : undefined} aria-selected={entry.selected ? true : undefined} aria-checked={entry.checked} data-menu-item-id={entry.id} data-testid={entry.testId ?? `menu-item-${entry.id}`} onFocus={() => setActiveIdx(idx)} onMouseEnter={(e) => { setActiveIdx(idx); if (hasSub && !entry.disabled) openSubmenu(entry, e.currentTarget, false); else setSubState(null); }} onClick={(e) => handleItemClick(entry, idx, e)}>
                    {entry.icon ? <span className="dot-menu__icon" aria-hidden="true">{entry.icon}</span> : null}
                    <span className="dot-menu__label">{entry.label}</span>
                    {entry.shortcut ? <span className="dot-menu__shortcut">{entry.shortcut}</span> : null}
                    {hasSub ? <span className="dot-menu__shortcut" aria-hidden="true">▸</span> : null}
                    {hint ? <span className="dot-menu__hint">{hint}</span> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>, portalRoot,
      )}
      {activeSub && subState ? <MenuSurface key={activeSub.id} open items={activeSub.children!} label={activeSub.label} triggerRef={subTriggerRef} parentId={id} rootMenuId={rootId} role="submenu" placement="right-start" postId={postId} rowKey={rowKey} ownerScrollRef={ownerScrollRef} autoFocus={subState.focusOnOpen} onClose={() => setSubState(null)} /> : null}
    </>
  );
}
