import { useEffect, useRef, useState } from 'react';
import type { MmSendResult } from '../api/realtimeTypes';
import { DotMenu } from './menu/DotMenu';
import { ComposerInput } from './composer/ComposerInput';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { applyMarkdownAction, insertMarkdownLink, type MarkdownFormatAction } from './composer/markdownActions';
import { ReplyTargetChip } from './composer/ReplyTargetChip';
import { useMmSend } from './composer/useMmSend';
import { useQuoteInsert } from './composer/useQuoteInsert';
import '../styles/agent-chat.css';
import './composer/composer.css';

export interface ComposerReplyTarget {
  postId: string;
  threadId: string;
  author: string;
  excerpt?: string;
}

export interface ComposerShellProps {
  threadId?: string | null;
  channelId?: string | null;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  sendDisabled?: boolean;
  replyTarget?: ComposerReplyTarget | null;
  onChange: (next: string) => void;
  onClearReplyTarget?: () => void;
  onCopyAndOpen?: () => void;
  onClearDraft?: () => void;
  onSent?: (result: MmSendResult) => void;
  extraStatus?: string;
}

export function ComposerShell({
  threadId = null, channelId = null, value, placeholder, disabled = false, sendDisabled = false,
  replyTarget = null, onChange, onClearReplyTarget, onCopyAndOpen, onClearDraft, onSent, extraStatus = '',
}: ComposerShellProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  useQuoteInsert({ value, disabled, onChange, textareaRef });

  const effectiveThreadId = replyTarget?.threadId || threadId || null;
  const ipcAvailable = typeof window !== 'undefined' && typeof window.mostiq?.mmConfirmSend === 'function';
  const { sending, sendError, sendNotice, sendNow } = useMmSend({
    threadId: effectiveThreadId, channelId,
    rootId: replyTarget?.threadId ?? null, replyToPostId: replyTarget?.postId ?? null,
    text: value, disabled, sendDisabled, onSent,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onDraftSync = (event: Event) => {
      if (disabled) return;
      const detail = (event as CustomEvent<{ threadId?: string; value?: string }>).detail;
      const id = detail?.threadId;
      if (!id || (id !== effectiveThreadId && id !== threadId) || typeof detail?.value !== 'string') return;
      onChange(detail.value);
      const focusEnd = () => {
        const el = textareaRef.current;
        if (!el || el.disabled) return;
        el.focus();
        const end = el.value.length;
        el.setSelectionRange(end, end);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusEnd);
      else focusEnd();
    };
    window.addEventListener('mostiq:draft-sync', onDraftSync);
    return () => window.removeEventListener('mostiq:draft-sync', onDraftSync);
  }, [disabled, effectiveThreadId, threadId, onChange]);

  const applySelectionEdit = (fn: (s: { value: string; selectionStart: number; selectionEnd: number }) => { value: string; selectionStart: number; selectionEnd: number } | null) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? value.length;
    const next = fn({ value, selectionStart: start, selectionEnd: end });
    if (!next) return false;
    onChange(next.value);
    if (el && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => { el.focus(); el.setSelectionRange(next.selectionStart, next.selectionEnd); });
    }
    return true;
  };

  const handleFormat = (action: MarkdownFormatAction) => { applySelectionEdit((s) => applyMarkdownAction(s, action)); };
  const handleInsertEmoji = (char: string) => {
    applySelectionEdit(({ value: v, selectionStart: st, selectionEnd: en }) => ({
      value: `${v.slice(0, st)}${char}${v.slice(en)}`,
      selectionStart: st + char.length,
      selectionEnd: st + char.length,
    }));
  };
  const statusMsg = sendError || sendNotice || extraStatus;

  return (
    <section className="composer-shell draft-composer ice-composer" data-testid="draft-composer" aria-label="Локальный черновик ответа">
      {replyTarget && onClearReplyTarget && (
        <ReplyTargetChip author={replyTarget.author} excerpt={replyTarget.excerpt} onClear={onClearReplyTarget} />
      )}
      <ComposerToolbar
        disabled={disabled}
        linkOpen={linkOpen}
        emojiOpen={emojiOpen}
        onFormat={handleFormat}
        onToggleLink={() => { setLinkOpen((v) => !v); setEmojiOpen(false); }}
        onInsertLink={(lbl, url) => applySelectionEdit((s) => insertMarkdownLink(s, lbl, url))}
        onToggleEmoji={() => { setEmojiOpen((v) => !v); setLinkOpen(false); }}
        onInsertEmoji={handleInsertEmoji}
        onClosePopovers={() => { setLinkOpen(false); setEmojiOpen(false); }}
      />
      <ComposerInput
        textareaRef={textareaRef}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        sending={sending}
        pickerOpen={linkOpen || emojiOpen}
        hasReplyTarget={Boolean(replyTarget)}
        onChange={onChange}
        onSend={() => void sendNow()}
        onFormat={handleFormat}
        onOpenLinkPopover={() => { setLinkOpen(true); setEmojiOpen(false); }}
        onClearReplyTarget={onClearReplyTarget}
        onClosePopovers={() => { setLinkOpen(false); setEmojiOpen(false); }}
      />
      <div className="composer-bottom-row">
        <div className="composer-actions-left">
          <DotMenu
            items={[
              ...(onCopyAndOpen ? [{ id: 'copy-open', label: 'Скопировать и открыть в MM', disabled, onSelect: onCopyAndOpen }] : []),
              ...(onClearDraft ? [{ id: 'clear-draft', label: 'Очистить черновик', disabled: disabled || value.length === 0, onSelect: onClearDraft }] : []),
            ]}
            label="Действия с черновиком"
            testId="composer-menu"
            menuTestId="composer-menu-surface"
          />
          {!ipcAvailable && (
            <span className="muted-text" data-testid="mm-send-ipc-hint">
              Требуется Electron IPC (`MM_SEND_IPC_REQUIRED`)
            </span>
          )}
        </div>
        <div className="composer-actions-right">
          <span className="composer-hint" data-testid="composer-enter-hint">Enter — отправить · Shift+Enter — перенос</span>
          <button
            type="button"
            className="ice-send-btn"
            data-testid="composer-send-btn"
            aria-label="Отправить сообщение"
            title="Отправить (Enter)"
            disabled={disabled || sendDisabled || sending || value.trim().length === 0}
            onClick={() => void sendNow()}
          >
            <span aria-hidden="true">↑</span>
          </button>
        </div>
      </div>
      <p className="draft-composer__status" role="status" aria-live="polite" data-testid="mm-send-status">
        {statusMsg}
      </p>
    </section>
  );
}
