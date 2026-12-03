import { useRef, useState } from 'react';
import type { MmSendResult } from '../api/realtimeTypes';
import { DotMenu } from './menu/DotMenu';
import { ComposerInput } from './composer/ComposerInput';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { applyMarkdownAction, insertMarkdownLink, type MarkdownFormatAction } from './composer/markdownActions';
import { ReplyTargetChip } from './composer/ReplyTargetChip';
import { useMmSend } from './composer/useMmSend';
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

  const effectiveThreadId = replyTarget?.threadId || threadId || null;
  const ipcAvailable = typeof window !== 'undefined' && typeof window.mostiq?.mmConfirmSend === 'function';
  const { sending, canSend, sendError, sendNotice, sendNow } = useMmSend({
    threadId: effectiveThreadId, channelId: effectiveThreadId ? null : channelId,
    rootId: replyTarget?.threadId ?? null, text: value, disabled, sendDisabled, onSent,
  });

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
    <section className="composer-shell draft-composer" data-testid="draft-composer" aria-label="Локальный черновик ответа">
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
        <span className="composer-hint">Enter — отправить · Shift+Enter — перенос</span>
        <div className="composer-actions-right">
          {!ipcAvailable && (
            <span className="muted-text" data-testid="mm-send-ipc-hint">
              Требуется Electron IPC (`MM_SEND_IPC_REQUIRED`)
            </span>
          )}
          <DotMenu
            items={[
              ...(onCopyAndOpen ? [{ id: 'copy-open', label: 'Скопировать и открыть в MM', disabled, onSelect: onCopyAndOpen }] : []),
              ...(onClearDraft ? [{ id: 'clear-draft', label: 'Очистить черновик', disabled: disabled || value.length === 0, onSelect: onClearDraft }] : []),
            ]}
            label="Действия с черновиком"
            testId="composer-menu"
            menuTestId="composer-menu-surface"
          />
          <button
            type="button"
            className="btn-primary"
            data-testid="mm-send-btn"
            disabled={!canSend || !ipcAvailable}
            onClick={() => void sendNow()}
          >
            {sending ? 'Отправка…' : 'Отправить в MM'}
          </button>
        </div>
      </div>
      <p className="draft-composer__status" role="status" aria-live="polite" data-testid="mm-send-status">
        {statusMsg}
      </p>
    </section>
  );
}
