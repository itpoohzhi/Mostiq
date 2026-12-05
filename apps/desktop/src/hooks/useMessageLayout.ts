import { useSyncExternalStore } from 'react';

export type MessageLayoutMode = 'compact_slack' | 'card_top';

const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

function getRawSnapshot(): string {
  if (typeof document === 'undefined') return '';
  return document.documentElement?.dataset?.messageLayout ?? '';
}

function getSnapshot(): MessageLayoutMode {
  return getRawSnapshot() === 'card_top' ? 'card_top' : 'compact_slack';
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!observer && typeof document !== 'undefined' && typeof MutationObserver !== 'undefined' && document.documentElement) {
    observer = new MutationObserver(() => { for (const fn of [...listeners]) fn(); });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-message-layout'] });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && observer) { observer.disconnect(); observer = null; }
  };
}

/** Реактивная подписка на раскладку сообщений (`compact_slack` / `card_top`). */
export function useMessageLayout(): MessageLayoutMode {
  return useSyncExternalStore(subscribe, getSnapshot, () => 'compact_slack');
}

/** Возвращает явно заданный `data-message-layout` либо `null`, если атрибут ещё не инициализирован. */
export function useExplicitMessageLayout(): MessageLayoutMode | null {
  const raw = useSyncExternalStore(subscribe, getRawSnapshot, () => '');
  return raw === 'card_top' || raw === 'compact_slack' ? raw : null;
}
