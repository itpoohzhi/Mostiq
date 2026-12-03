import { useLayoutEffect, type RefObject } from 'react';

const MIN_HEIGHT = 112;
const MAX_HEIGHT = 320;

function readCssHeight(textarea: HTMLTextAreaElement, prop: string, fallback: number): number {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return fallback;
  const raw = window.getComputedStyle(textarea).getPropertyValue(prop);
  const parsed = Number.parseFloat(raw);
  return Number.isNaN(parsed) ? fallback : parsed;
}

export function useAutoGrow(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  value: string,
): void {
  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    textarea.style.height = 'auto';
    if (!value) {
      textarea.style.height = '';
      return;
    }

    const minHeight = readCssHeight(textarea, '--composer-min-h', MIN_HEIGHT);
    const maxHeight = readCssHeight(textarea, '--composer-max-h', MAX_HEIGHT);
    const height = Math.min(maxHeight, Math.max(minHeight, textarea.scrollHeight));
    textarea.style.height = `${height}px`;
  }, [textareaRef, value]);
}
