import { useEffect, useRef, type RefObject } from 'react';
import { insertQuoteIntoDraft } from '../../lib/quoteMarkdown';

export interface QuoteInsertOptions {
  value: string;
  disabled?: boolean;
  onChange: (next: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onNotice?: (message: string) => void;
}

/** REQ-04: слушает window `mostiq:quote` и вставляет blockquote в активный черновик. */
export function useQuoteInsert({ value, disabled = false, onChange, textareaRef, onNotice }: QuoteInsertOptions): void {
  const stateRef = useRef({ value, disabled, onChange, onNotice });
  stateRef.current = { value, disabled, onChange, onNotice };
  const seenNonceRef = useRef<string | null>(null);

  useEffect(() => {
    const handler = (raw: Event) => {
      const ev = raw as CustomEvent<{ text?: string; nonce?: string | number }>;
      const s = stateRef.current;
      if (s.disabled || ev.defaultPrevented) return;
      const text = typeof ev.detail?.text === 'string' ? ev.detail.text : '';
      if (!text.trim()) return;
      const nonce = ev.detail?.nonce != null ? String(ev.detail.nonce) : null;
      if (nonce && seenNonceRef.current === nonce) { ev.preventDefault(); return; }
      const next = insertQuoteIntoDraft(s.value, text);
      if (next.value === s.value) return;
      ev.preventDefault();
      if (nonce) seenNonceRef.current = nonce;
      s.onChange(next.value);
      s.onNotice?.('Цитата добавлена в локальный черновик');
      const el = textareaRef.current;
      if (!el) return;
      const focus = () => { try { el.focus(); el.setSelectionRange(next.caret, next.caret); } catch { /* JSDOM */ } };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focus); else focus();
    };
    window.addEventListener('mostiq:quote', handler as EventListener);
    return () => window.removeEventListener('mostiq:quote', handler as EventListener);
  }, [textareaRef]);
}
