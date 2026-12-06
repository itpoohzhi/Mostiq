/** Единая точка «открыть цель» (канал / тред / пост): слабая связность через window-событие. */
export const OPEN_TARGET_EVENT = 'mostiq:open-target';

export interface OpenTargetPayload {
  channelId?: string;
  threadId?: string;
  postId?: string;
  /** Подсветить целевой пост после перехода. */
  highlight?: boolean;
}

export function openTarget(target: OpenTargetPayload): void {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent<OpenTargetPayload>(OPEN_TARGET_EVENT, { detail: target }));
}
