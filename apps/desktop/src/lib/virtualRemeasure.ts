import type { Virtualizer } from '@tanstack/react-virtual';

/** Re-measures all mounted virtualized rows in place without wiping itemSizeCache to estimateSize. */
export function remeasureVirtualContainer<TScroll extends Element, TItem extends Element>(
  virtualizer: Virtualizer<TScroll, TItem>,
  container: TScroll | null,
): void {
  const nodes = container ? Array.from(container.querySelectorAll<TItem>('[data-index]')) : [];
  for (const node of nodes) {
    if (node.isConnected) virtualizer.measureElement(node);
  }
}
