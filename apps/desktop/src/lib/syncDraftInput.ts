export function syncDraftInput(threadId: string): void {
  if (typeof document === 'undefined' || typeof HTMLTextAreaElement === 'undefined') return;
  const el = document.querySelector<HTMLTextAreaElement>('[data-testid="draft-composer-input"]');
  if (!el || el.disabled) return;
  try {
    const val = window.localStorage?.getItem(`mostiq_draft_${threadId}`) ?? '';
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    if (val && el.value !== val) {
      if (setter) setter.call(el, val);
      else el.value = val;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.focus();
  } catch { /* ignore */ }
}
