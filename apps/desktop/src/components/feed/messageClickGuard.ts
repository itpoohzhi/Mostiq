import type { MouseEvent as ReactMouseEvent } from 'react';

const INTERACTIVE_SELECTOR = [
  'a', 'button', 'input', 'textarea', 'select', 'label', 'summary',
  '[role="button"]', '[role="link"]', '[role="menu"]', '[role="menuitem"]',
  '[data-no-open]', '.mention-chip',
].join(',');

export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return target.closest(INTERACTIVE_SELECTOR) !== null;
}

export function shouldIgnoreMessageClick(event: MouseEvent | ReactMouseEvent): boolean {
  if (event.button !== 0) return true;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return true;
  if (isInteractiveTarget(event.target)) return true;
  if (typeof window === 'undefined') return false;
  return Boolean(window.getSelection()?.toString().trim());
}
