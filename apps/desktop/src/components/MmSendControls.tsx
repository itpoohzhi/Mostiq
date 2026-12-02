import { useState } from 'react';
import {
  canSendMmMessages,
  MM_SEND_IPC_REQUIRED,
  MmSendError,
  sendMmMessage,
} from '../api/mmRealtime';
import type { MmSendResult } from '../api/realtimeTypes';

export interface MmSendControlsProps {
  threadId: string | null;
  text: string;
  disabled?: boolean;
  onSent?: (result: MmSendResult) => void;
  onStatus?: (message: string) => void;
  onError?: (message: string) => void;
}

const IPC_REQUIRED_HINT = `Отправка в MM недоступна в browser-only preview (${MM_SEND_IPC_REQUIRED})`;

function resolveButtonTitle(opts: {
  ipcAvailable: boolean;
  hasThread: boolean;
  hasText: boolean;
}): string {
  if (!opts.ipcAvailable) return IPC_REQUIRED_HINT;
  if (!opts.hasThread) return 'Выберите тред для отправки сообщения';
  if (!opts.hasText) return 'Введите текст сообщения для отправки в MM';
  return 'Отправить сообщение в Mattermost через системный диалог подтверждения';
}

function formatSendFailure(result: MmSendResult): string {
  const code = result.error_code?.trim();
  const detail = (result.error ?? result.message ?? '').trim();
  if (code && detail) return detail.includes(code) ? detail : `${code}: ${detail}`;
  if (code) return code;
  return detail || 'Не удалось отправить сообщение в Mattermost';
}

/** Кнопка подтверждённой отправки ответа в Mattermost строго через Electron Main IPC. */
export function MmSendControls({
  threadId,
  text,
  disabled = false,
  onSent,
  onStatus,
  onError,
}: MmSendControlsProps) {
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

  const ipcAvailable = canSendMmMessages();
  const trimmedThreadId = (threadId ?? '').trim();
  const hasThread = trimmedThreadId.length > 0;
  const hasText = text.trim().length > 0;
  const isDisabled = disabled || sending || !ipcAvailable || !hasThread || !hasText;
  const buttonTitle = resolveButtonTitle({ ipcAvailable, hasThread, hasText });

  const reportError = (message: string) => {
    setFeedback({ text: message, isError: true });
    onError?.(message);
  };

  const reportStatus = (message: string) => {
    setFeedback({ text: message, isError: false });
    onStatus?.(message);
  };

  const handleSend = async () => {
    if (!canSendMmMessages()) {
      reportError(IPC_REQUIRED_HINT);
      return;
    }
    if (disabled || sending || !hasThread || !hasText) return;

    setSending(true);
    setFeedback(null);
    try {
      const result = await sendMmMessage({ thread_id: trimmedThreadId, text });
      if (result.cancelled) {
        reportStatus('Отправка отменена');
        return;
      }
      if (result.ok) {
        reportStatus('Сообщение отправлено в Mattermost');
        onSent?.(result);
        return;
      }
      reportError(formatSendFailure(result));
    } catch (err) {
      const message = err instanceof MmSendError ? err.message : String(err);
      reportError(message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="mm-send-controls" data-testid="mm-send-controls">
      <button
        type="button"
        className="btn-primary"
        data-testid="mm-send-btn"
        disabled={isDisabled}
        title={buttonTitle}
        onClick={() => void handleSend()}
      >
        {sending ? 'Отправка…' : 'Отправить в MM'}
      </button>
      {!ipcAvailable && (
        <span className="muted-text" data-testid="mm-send-ipc-hint">
          {IPC_REQUIRED_HINT}
        </span>
      )}
      {feedback && (
        <span
          className={feedback.isError ? 'muted-text error' : 'muted-text'}
          role={feedback.isError ? 'alert' : 'status'}
          aria-live="polite"
          data-testid="mm-send-status"
        >
          {feedback.text}
        </span>
      )}
    </div>
  );
}

export default MmSendControls;
