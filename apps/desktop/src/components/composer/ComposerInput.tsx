import type { RefObject } from 'react';
import type { MarkdownFormatAction } from './markdownActions';
import { useComposerKeys } from './useComposerKeys';
import { useAutoGrow } from './useAutoGrow';

export interface ComposerInputProps {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  sending?: boolean;
  pickerOpen?: boolean;
  hasReplyTarget?: boolean;
  onChange: (value: string) => void;
  onSend: () => void;
  onFormat: (action: MarkdownFormatAction) => void;
  onOpenLinkPopover: () => void;
  onClearReplyTarget?: () => void;
  onClosePopovers?: () => void;
}

export function ComposerInput({
  textareaRef,
  value,
  placeholder = 'Подготовьте текст ответа локально…',
  disabled = false,
  sending = false,
  pickerOpen = false,
  hasReplyTarget = false,
  onChange,
  onSend,
  onFormat,
  onOpenLinkPopover,
  onClearReplyTarget,
  onClosePopovers,
}: ComposerInputProps) {
  useAutoGrow(textareaRef, value);
  const keys = useComposerKeys({
    text: value,
    disabled,
    sending,
    pickerOpen,
    hasReplyTarget,
    onSend,
    onFormat,
    onOpenLinkPopover,
    onClearReplyTarget,
    onClosePopovers,
  });

  return (
    <textarea
      ref={textareaRef}
      className="draft-composer__input"
      data-testid="draft-composer-input"
      aria-label="Локальный черновик ответа"
      placeholder={placeholder}
      rows={5}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={keys.onKeyDown}
      onCompositionStart={keys.onCompositionStart}
      onCompositionEnd={keys.onCompositionEnd}
    />
  );
}
