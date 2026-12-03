import { useCallback, useRef, type KeyboardEvent } from 'react';
import { applyMarkdownAction, type MarkdownFormatAction } from './markdownActions';

export interface UseComposerKeysOptions {
  text: string;
  disabled?: boolean;
  sending?: boolean;
  pickerOpen?: boolean;
  menuOpen?: boolean;
  hasReplyTarget?: boolean;
  onSend: () => void;
  onFormat: (action: MarkdownFormatAction) => void;
  onOpenLinkPopover: () => void;
  onClearReplyTarget?: () => void;
  onClosePopovers?: () => void;
}

export function useComposerKeys({
  text,
  disabled = false,
  sending = false,
  pickerOpen = false,
  menuOpen = false,
  hasReplyTarget = false,
  onSend,
  onFormat,
  onOpenLinkPopover,
  onClearReplyTarget,
  onClosePopovers,
}: UseComposerKeysOptions) {
  const composingRef = useRef(false);

  const onCompositionStart = useCallback(() => { composingRef.current = true; }, []);
  const onCompositionEnd = useCallback(() => {
    composingRef.current = false;
  }, []);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    const isIme = composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229;
    if (event.key === 'Escape') {
      if (pickerOpen || menuOpen) {
        event.preventDefault();
        onClosePopovers?.();
        return;
      }
      if (hasReplyTarget) {
        event.preventDefault();
        onClearReplyTarget?.();
      }
      return;
    }

    const mod = event.metaKey || event.ctrlKey;
    if (mod && !event.altKey) {
      const k = event.key.toLowerCase();
      if (k === 'b' && !event.shiftKey) { event.preventDefault(); onFormat('bold'); return; }
      if (k === 'i' && !event.shiftKey) { event.preventDefault(); onFormat('italic'); return; }
      if (k === 'e' && !event.shiftKey) { event.preventDefault(); onFormat('code'); return; }
      if (k === 'k' && !event.shiftKey) { event.preventDefault(); onOpenLinkPopover(); return; }
      if (k === 'k' && event.shiftKey) { event.preventDefault(); onFormat('codeblock'); return; }
      if (k === 'l' && event.shiftKey) { event.preventDefault(); onFormat('list'); return; }
      if (k === 'q' && event.shiftKey) { event.preventDefault(); onFormat('quote'); return; }
      if (event.key === 'Enter' && !disabled && !sending && !isIme && text.trim()) {
        event.preventDefault();
        onSend();
        return;
      }
    }

    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      if (isIme || pickerOpen || menuOpen) return;
      event.preventDefault();
      if (!disabled && !sending && text.trim()) onSend();
    }
  }, [text, disabled, sending, pickerOpen, menuOpen, hasReplyTarget, onSend, onFormat, onOpenLinkPopover, onClearReplyTarget, onClosePopovers]);

  return { onKeyDown, onCompositionStart, onCompositionEnd, applyMarkdownAction };
}
