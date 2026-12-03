import type { KeyboardEvent } from 'react';
import { popoverManager, type PopoverCloseReason } from './popoverManager';
import type { MenuActionItem } from './MenuSurface';

interface MenuKeyboardOptions {
  id: string; rootId: string; isSubmenu: boolean; activeIdx: number;
  actionItems: readonly MenuActionItem[];
  itemRefs: { current: Array<HTMLButtonElement | null> };
  onClose: (reason: PopoverCloseReason) => void;
  focusIndex: (idx: number) => void;
  clearSubmenu: () => void;
  openSubmenu: (item: MenuActionItem, el: HTMLElement | null, focus: boolean) => void;
  activateItem: (item: MenuActionItem) => void;
}

function typeahead(items: readonly MenuActionItem[], from: number, char: string): number {
  const needle = char.toLocaleLowerCase();
  for (let step = 1; step <= items.length; step += 1) {
    const idx = (from + step) % items.length;
    if (items[idx].label.trim().toLocaleLowerCase().startsWith(needle)) return idx;
  }
  return -1;
}

export function useMenuKeyboard(o: MenuKeyboardOptions) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    const { key } = event;
    if (key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      if (!popoverManager.close(o.id, 'escape', { restoreFocus: true })) o.onClose('escape');
      return;
    }
    if (key === 'Tab') { popoverManager.close(o.rootId, 'blur', { restoreFocus: false }); return; }
    const target = event.target as HTMLElement;
    const header = target.closest?.('[data-menu-header]');
    if (header && event.currentTarget.contains(header)) {
      if (key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); o.focusIndex(0); }
      if ((key === 'ArrowLeft' || key === 'ArrowRight') && target instanceof HTMLButtonElement) {
        const buttons = Array.from(header.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        const at = buttons.indexOf(target);
        if (at >= 0 && buttons.length) {
          event.preventDefault(); event.stopPropagation();
          buttons[(at + (key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length].focus();
        }
      }
      return;
    }
    if (key === 'ArrowLeft' && o.isSubmenu) {
      event.preventDefault(); event.stopPropagation();
      if (!popoverManager.close(o.id, 'programmatic', { restoreFocus: true })) o.onClose('programmatic');
      return;
    }
    if (o.actionItems.length === 0) return;
    if (key === 'ArrowUp' && o.activeIdx === 0) {
      const button = event.currentTarget.querySelector<HTMLButtonElement>('[data-menu-header] button:not(:disabled)');
      if (button) { event.preventDefault(); event.stopPropagation(); button.focus(); return; }
    }
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault(); o.clearSubmenu();
      const n = o.actionItems.length;
      o.focusIndex(key === 'Home' ? 0 : key === 'End' ? n - 1 : key === 'ArrowDown' ? (o.activeIdx + 1) % n : (o.activeIdx - 1 + n) % n);
      return;
    }
    if (key === 'ArrowRight') {
      const cur = o.actionItems[o.activeIdx];
      if (cur && !cur.disabled && cur.children?.length) { event.preventDefault(); o.openSubmenu(cur, o.itemRefs.current[o.activeIdx], true); }
      return;
    }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault(); event.stopPropagation();
      const cur = o.actionItems[o.activeIdx];
      if (!cur || cur.disabled) return;
      if (cur.children?.length) o.openSubmenu(cur, o.itemRefs.current[o.activeIdx], true); else o.activateItem(cur);
      return;
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const hit = typeahead(o.actionItems, o.activeIdx, key);
      if (hit >= 0) { event.preventDefault(); o.clearSubmenu(); o.focusIndex(hit); }
    }
  };
}
