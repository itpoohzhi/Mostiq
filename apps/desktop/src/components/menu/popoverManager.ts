export const MENU_LAYER_ID = 'mostiq-menu-layer';

export type PopoverRole = 'menu' | 'submenu' | 'dialog' | 'tooltip';
export type PopoverCloseReason = 'escape' | 'outside' | 'blur' | 'scroll' | 'resize' | 'detach' | 'programmatic' | 'replaced';

export interface PopoverLayerInput {
  id: string; parentId?: string | null; role?: PopoverRole;
  triggerEl?: HTMLElement | null; getSurfaceEl?: () => HTMLElement | null; ownerScrollEl?: HTMLElement | null;
  postId?: string | null; rowKey?: string | null;
  onClose: (reason: PopoverCloseReason) => void;
}
export interface PopoverStackItem { readonly id: string; readonly parentId: string | null; readonly role: PopoverRole; }
export interface RestoreFocusOptions { triggerEl?: HTMLElement | null; postId?: string | null; rowKey?: string | null; doc?: Document; }
interface InternalLayer extends PopoverLayerInput { parentId: string | null; role: PopoverRole; postId: string | null; rowKey: string | null; }

const FOCUSABLE_SEL = 'button:not(:disabled),[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])';
const stack: InternalLayer[] = [];
let listening = false;

const escapeAttr = (v: string): string =>
  typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(v) : v.replace(/["\\]/g, '\\$&');
const inSurface = (l: InternalLayer, node: Node | null): boolean => Boolean(node && l.getSurfaceEl?.()?.contains(node));

export function checkBodyPortalSafety(doc: Document = document): string[] {
  if (!doc.body || typeof getComputedStyle !== 'function') return [];
  const cs = getComputedStyle(doc.body);
  return (['transform', 'filter', 'contain'] as const).flatMap((prop) => {
    const val = (cs.getPropertyValue(prop) || (cs as unknown as Record<string, string>)[prop] || '').trim();
    return val && val !== 'none' ? [`${prop}: ${val}`] : [];
  });
}

export function ensureMenuLayer(doc: Document = document): HTMLElement {
  const violations = checkBodyPortalSafety(doc);
  if (violations.length > 0) {
    throw new Error(`[popoverManager] document.body violates portal invariant (${violations.join(', ')})`);
  }
  let layer = doc.getElementById(MENU_LAYER_ID);
  if (!layer) {
    layer = doc.createElement('div');
    layer.id = MENU_LAYER_ID;
    layer.dataset.mostiqMenuLayer = 'true';
  }
  if (layer.parentElement !== doc.body) doc.body.appendChild(layer);
  return layer;
}

function tryFocus(el: HTMLElement | null, doc: Document, allowTabIndex = false): HTMLElement | null {
  if (!el || !el.isConnected || el === doc.body || el === doc.documentElement) return null;
  if (('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) || el.getAttribute('aria-disabled') === 'true') return null;
  if (allowTabIndex && el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus({ preventScroll: true });
  return doc.activeElement === el && doc.activeElement !== doc.body ? el : null;
}

export function restoreMenuFocus({ triggerEl, postId, rowKey, doc = document }: RestoreFocusOptions): HTMLElement | null {
  const direct = tryFocus(triggerEl ?? null, doc);
  if (direct) return direct;
  if (postId) {
    const k = escapeAttr(postId);
    const postEl = doc.querySelector<HTMLElement>(`[data-post-id="${k}"],[data-message-id="${k}"]`);
    const hit = tryFocus(postEl?.querySelector<HTMLElement>(FOCUSABLE_SEL) ?? null, doc) ?? tryFocus(postEl, doc, true);
    if (hit) return hit;
  }
  if (rowKey) {
    const k = escapeAttr(rowKey);
    const hit = tryFocus(doc.querySelector<HTMLElement>(`[data-row-key="${k}"] .rail-row__actions ${FOCUSABLE_SEL}`), doc)
      ?? tryFocus(doc.querySelector<HTMLElement>(`[data-row-key="${k}"]`), doc, true);
    if (hit) return hit;
  }
  return tryFocus(doc.querySelector<HTMLElement>('[data-testid="message-feed-scroll"]'), doc, true)
    ?? tryFocus(doc.querySelector<HTMLElement>('[data-testid="thread-list"],main,[role="main"],#root'), doc, true);
}

function syncListeners(active: boolean): void {
  if (active === listening || typeof document === 'undefined' || typeof window === 'undefined') return;
  listening = active;
  if (active) {
    document.addEventListener('keydown', onKeyDown, { capture: true });
    document.addEventListener('pointerdown', onPointerDown, { capture: true });
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
  } else {
    document.removeEventListener('keydown', onKeyDown, { capture: true });
    document.removeEventListener('pointerdown', onPointerDown, { capture: true });
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('scroll', onScroll, { capture: true });
  }
}

function closeFrom(fromIdx: number, reason: PopoverCloseReason, shouldRestore: boolean): void {
  if (fromIdx < 0 || fromIdx >= stack.length) return;
  const removed = stack.splice(fromIdx);
  if (stack.length === 0) syncListeners(false);
  for (let i = removed.length - 1; i >= 0; i -= 1) removed[i].onClose(reason);
  if (shouldRestore && typeof document !== 'undefined') {
    const { triggerEl, postId, rowKey } = removed[0];
    restoreMenuFocus({ triggerEl, postId, rowKey });
  }
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || stack.length === 0) return;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation?.();
  closeFrom(stack.length - 1, 'escape', true);
}

function onPointerDown(event: PointerEvent): void {
  if (stack.length === 0) return;
  const target = event.target instanceof Node ? event.target : null;
  let keepIdx = -1;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (inSurface(stack[i], target) || Boolean(target && stack[i].triggerEl?.contains(target))) { keepIdx = i; break; }
  }
  if (keepIdx === stack.length - 1) return;
  const wasInside = stack.slice(keepIdx + 1).some((l) => inSurface(l, document.activeElement));
  const targetFocusable = target instanceof Element && Boolean(target.closest(FOCUSABLE_SEL));
  closeFrom(keepIdx + 1, 'outside', wasInside && !targetFocusable);
}

function onWindowBlur(): void { if (stack.length > 0) closeFrom(0, 'blur', false); }

function onScroll(event: Event): void {
  if (stack.length === 0) return;
  const target = event.target;
  if (target instanceof Node && stack.some((l) => inSurface(l, target))) return;
  const idx = stack.findIndex((l) =>
    target === window || target === document || target === document.documentElement || target === document.body
    || (l.ownerScrollEl != null && l.ownerScrollEl === target)
    || Boolean(target instanceof Node && l.triggerEl && target.contains(l.triggerEl)),
  );
  if (idx >= 0) closeFrom(idx, 'scroll', stack.slice(idx).some((l) => inSurface(l, document.activeElement)));
}

function openLayer(input: PopoverLayerInput): () => void {
  if (typeof document !== 'undefined') ensureMenuLayer(document);
  const postHost = input.triggerEl?.closest<HTMLElement>('[data-post-id],[data-message-id]');
  const record: InternalLayer = {
    ...input, parentId: input.parentId ?? null, role: input.role ?? (input.parentId ? 'submenu' : 'menu'),
    postId: input.postId ?? postHost?.getAttribute('data-post-id') ?? postHost?.getAttribute('data-message-id') ?? null,
    rowKey: input.rowKey ?? input.triggerEl?.closest<HTMLElement>('[data-row-key]')?.getAttribute('data-row-key') ?? null,
  };
  const existing = stack.findIndex((l) => l.id === record.id);
  if (existing >= 0) { stack[existing] = record; } else {
    const cut = record.parentId ? stack.findIndex((l) => l.id === record.parentId) + 1 : 0;
    if (cut < stack.length) closeFrom(cut, 'replaced', false);
    stack.push(record);
    syncListeners(true);
  }
  return () => { popoverManager.close(record.id, 'programmatic', { restoreFocus: false }); };
}

export const popoverManager = {
  ensureLayer: ensureMenuLayer, open: openLayer,
  close(id: string, reason: PopoverCloseReason = 'programmatic', opts?: { restoreFocus?: boolean }): boolean {
    const idx = stack.findIndex((l) => l.id === id);
    if (idx < 0) return false;
    closeFrom(idx, reason, opts?.restoreFocus ?? reason === 'escape');
    return true;
  },
  closeTop(reason: PopoverCloseReason = 'programmatic', opts?: { restoreFocus?: boolean }): boolean {
    if (stack.length === 0) return false;
    closeFrom(stack.length - 1, reason, opts?.restoreFocus ?? reason === 'escape');
    return true;
  },
  closeAll: (reason: PopoverCloseReason = 'programmatic', opts?: { restoreFocus?: boolean }): void => {
    if (stack.length > 0) closeFrom(0, reason, opts?.restoreFocus ?? false);
  },
  getStack: (): readonly PopoverStackItem[] => stack.map(({ id, parentId, role }) => ({ id, parentId, role })),
  isTop: (id: string): boolean => stack.length > 0 && stack[stack.length - 1].id === id,
  has: (id: string): boolean => stack.some((l) => l.id === id),
  reset(): void { stack.length = 0; syncListeners(false); },
};
