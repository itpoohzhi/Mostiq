import { useCallback, type KeyboardEvent, type RefObject } from 'react';

/** Клавиатурная навигация (ArrowUp/ArrowDown/Home/End/Escape/Enter) для menu внутри <details>. */
export function useMenuKeyboard(
  detailsRef: RefObject<HTMLDetailsElement | null>,
  summaryRef: RefObject<HTMLElement | null>,
) {
  const focusAt = useCallback((idx: number) => {
    const items = Array.from(detailsRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    if (items.length === 0) return;
    const bounded = ((idx % items.length) + items.length) % items.length;
    items.forEach((el, i) => { el.tabIndex = i === bounded ? 0 : -1; });
    items[bounded].focus();
  }, [detailsRef]);

  const onToggle = useCallback(() => {
    const details = detailsRef.current;
    if (!details?.open) return;
    const items = Array.from(details.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    const checkedIdx = items.findIndex((el) => el.getAttribute('aria-checked') === 'true');
    requestAnimationFrame(() => focusAt(checkedIdx >= 0 ? checkedIdx : 0));
  }, [detailsRef, focusAt]);

  const onMenuKeyDown = useCallback((e: KeyboardEvent<HTMLElement>) => {
    const items = Array.from(detailsRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    const activeIdx = Math.max(0, items.indexOf(document.activeElement as HTMLElement));
    if (e.key === 'ArrowDown') { e.preventDefault(); focusAt(activeIdx + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusAt(activeIdx - 1); }
    else if (e.key === 'Home') { e.preventDefault(); focusAt(0); }
    else if (e.key === 'End') { e.preventDefault(); focusAt(items.length - 1); }
    else if (e.key === 'Escape') {
      e.preventDefault();
      if (detailsRef.current) detailsRef.current.open = false;
      summaryRef.current?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      const target = document.activeElement as HTMLElement | null;
      if (target && target.getAttribute('role') === 'menuitemradio') {
        e.preventDefault();
        target.click();
      }
    }
  }, [detailsRef, summaryRef, focusAt]);

  return { onToggle, onMenuKeyDown };
}
