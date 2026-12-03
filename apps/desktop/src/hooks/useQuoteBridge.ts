import { useEffect, useRef } from 'react';
import { getBridge } from '../api';
import { formatMarkdownBlockquote } from '../lib/quoteMarkdown';
import { parseNavigateEvent } from '../lib/navTarget';

export interface QuoteBridgeOptions {
  onNotice?: (message: string) => void;
  onExternalNavigate?: (threadId: string, postId?: string | null) => void;
}

/** REQ-04/05: мост core-событий выделения и deep-link навигации в UI. */
export function useQuoteBridge({ onNotice, onExternalNavigate }: QuoteBridgeOptions = {}): void {
  const cbRef = useRef({ onNotice, onExternalNavigate });
  cbRef.current = { onNotice, onExternalNavigate };

  useEffect(() => {
    const handle = (raw: unknown) => {
      const ev = raw as { type?: string; text?: string; nonce?: string | number } | null;
      const type = ev?.type;
      if (!type) return;
      if (type === 'ui.quote_selection') {
        const text = typeof ev.text === 'string' ? ev.text : '';
        if (!text.trim()) return;
        const nonce = ev.nonce != null ? String(ev.nonce) : `${Date.now()}`;
        const custom = new CustomEvent('mostiq:quote', { detail: { text, nonce }, cancelable: true });
        window.dispatchEvent(custom);
        if (custom.defaultPrevented) return;
        const quote = formatMarkdownBlockquote(text);
        try { void Promise.resolve(navigator.clipboard?.writeText?.(quote)).catch(() => {}); } catch { /* no clipboard */ }
        cbRef.current.onNotice?.('Нет активного поля ответа — цитата скопирована');
        return;
      }
      if (type === 'ui.navigate_thread') {
        const target = parseNavigateEvent(ev);
        if (target) cbRef.current.onExternalNavigate?.(target.threadId, target.postId);
      }
    };
    const off = getBridge().onEvent(handle);
    return () => { off?.(); };
  }, []);
}
