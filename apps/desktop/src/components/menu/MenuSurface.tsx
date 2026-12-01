import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ensureMenuLayer, popoverManager, type PopoverCloseReason, type PopoverRole } from './popoverManager';
import { useAnchoredMenu, type MenuPlacement, type RectLike } from './useAnchoredMenu';

export interface MenuSeparatorItem { kind: 'separator'; id: string; }
export interface MenuActionItem {
  kind?: 'item'; id: string; label: string; icon?: ReactNode; shortcut?: string; hint?: string;
  disabled?: boolean; reason?: string; nextStep?: string; checked?: boolean; selected?: boolean;
  keepOpen?: boolean; testId?: string; onSelect?: () => void; children?: readonly MenuItem[];
}
export type MenuItem = MenuActionItem | MenuSeparatorItem;
export interface MenuSurfaceProps {
  open: boolean; items: readonly MenuItem[]; onClose: (reason: PopoverCloseReason) => void; label: string;
  triggerRef?: RefObject<HTMLElement | null>; anchorRect?: RectLike | null; placement?: MenuPlacement;
  parentId?: string | null; rootMenuId?: string; role?: PopoverRole; postId?: string | null; rowKey?: string | null;
  ownerScrollRef?: RefObject<HTMLElement | null>; initialFocus?: 'first' | 'last'; autoFocus?: boolean;
  id?: string; className?: string; testId?: string;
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

function findTypeaheadIndex(items: readonly MenuActionItem[], fromIdx: number, char: string): number {
  const needle = char.toLocaleLowerCase();
  for (let step = 1; step <= items.length; step += 1) {
    const idx = (fromIdx + step) % items.length;
    if (items[idx].label.trim().toLocaleLowerCase().startsWith(needle)) return idx;
  }
  return -1;
}

export function MenuSurface(props: MenuSurfaceProps) {
  const { open, items, onClose, label, triggerRef, anchorRect, placement, parentId = null, rootMenuId, role, postId, rowKey, ownerScrollRef, initialFocus = 'first', autoFocus = true, className, testId } = props;
  const isSubmenu = role === 'submenu' || Boolean(parentId);
  const { id, portalTarget, menuRef, position, style } = useAnchoredMenu({
    open, onClose, triggerRef, anchorRect, placement: placement ?? (isSubmenu ? 'right-start' : 'bottom-end'),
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

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key } = event;
    if (key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!popoverManager.close(id, 'escape', { restoreFocus: true })) onClose('escape'); return; }
    if (key === 'Tab') { popoverManager.close(rootId, 'blur', { restoreFocus: false }); return; }
    if (key === 'ArrowLeft' && isSubmenu) { event.preventDefault(); event.stopPropagation(); if (!popoverManager.close(id, 'programmatic', { restoreFocus: true })) onClose('programmatic'); return; }
    if (actionItems.length === 0) return;
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault(); setSubState(null);
      const n = actionItems.length;
      focusIndex(key === 'Home' ? 0 : key === 'End' ? n - 1 : key === 'ArrowDown' ? (activeIdx + 1) % n : (activeIdx - 1 + n) % n);
      return;
    }
    if (key === 'ArrowRight') { const cur = actionItems[activeIdx]; if (cur && !cur.disabled && cur.children?.length) { event.preventDefault(); openSubmenu(cur, itemRefs.current[activeIdx], true); } return; }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault(); event.stopPropagation();
      const cur = actionItems[activeIdx];
      if (!cur || cur.disabled) return;
      if (cur.children?.length) openSubmenu(cur, itemRefs.current[activeIdx], true); else activateItem(cur);
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const hit = findTypeaheadIndex(actionItems, activeIdx, key);
      if (hit >= 0) { event.preventDefault(); setSubState(null); focusIndex(hit); }
    }
  };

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
        <div id={id} ref={menuRef} role="menu" aria-label={label} className={surfaceClass} style={style} data-placement={position.placement} data-submenu={isSubmenu ? 'true' : undefined} data-testid={testId ?? (isSubmenu ? 'dot-submenu' : 'dot-menu')} onKeyDown={handleKeyDown}>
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
        </div>,
        portalRoot,
      )}
      {activeSub && subState ? <MenuSurface key={activeSub.id} open items={activeSub.children!} label={activeSub.label} triggerRef={subTriggerRef} parentId={id} rootMenuId={rootId} role="submenu" placement="right-start" postId={postId} rowKey={rowKey} ownerScrollRef={ownerScrollRef} autoFocus={subState.focusOnOpen} onClose={() => setSubState(null)} /> : null}
    </>
  );
}
