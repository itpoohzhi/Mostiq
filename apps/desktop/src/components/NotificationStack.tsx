import type { NotificationItem } from '../api';
import { AlertTriangleIcon, BellIcon } from './icons';

export interface NotificationAttachment {
  name: string;
}

export interface NotificationToastItem extends NotificationItem {
  schema_version?: string;
  channel_name?: string;
  thread_title?: string;
  author_name?: string;
  attachments?: NotificationAttachment[];
  attachment_count?: number;
}

export interface NotificationStackProps {
  notice?: string | null;
  error?: string | null;
  notifications?: NotificationToastItem[];
  onDismissNotice?: () => void;
  onDismissError?: () => void;
  onRetry?: () => void;
  onDismiss?: (id: string) => void;
}

function CloseIcon() {
  return (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

function formatErrorMessage(raw: string): string {
  const firstLine = raw.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  const cleaned = firstLine.replace(/^(Error|TypeError|SyntaxError|ReferenceError|RangeError):\s*/i, '').trim();
  return cleaned || 'Произошёл сбой при обращении к сервису';
}

function renderAttachmentsFallback(item: NotificationToastItem): string | null {
  if (item.body) return null;
  if (item.attachments && item.attachments.length > 0) {
    return item.attachments.map((att) => att.name).filter(Boolean).join(', ') || null;
  }
  if ((item.attachment_count ?? 0) > 0) {
    return `Вложения: ${item.attachment_count}`;
  }
  return null;
}

/** Displays system notice/error banners and silent toast notifications (notification/v1). */
export function NotificationStack({
  notice,
  error,
  notifications = [],
  onDismissNotice,
  onDismissError,
  onRetry,
  onDismiss,
}: NotificationStackProps) {
  const visible = notifications
    .filter((item) => item.title || item.body || item.channel_name || item.thread_title || item.author_name || (item.attachment_count ?? 0) > 0 || (item.attachments?.length ?? 0) > 0)
    .slice(0, 3);
  if (!notice && !error && visible.length === 0) return null;

  return (
    <div className="notification-stack">
      {error ? (
        <div role="alert" className="banner banner--error error">
          <AlertTriangleIcon size={16} className="banner__icon" />
          <span className="banner__text">
            <strong>Не удалось выполнить действие:</strong> {formatErrorMessage(error)}
          </span>
          {onRetry ? (
            <button type="button" className="banner__action" data-testid="retry-app-btn" onClick={onRetry}>
              Повторить
            </button>
          ) : null}
          {onDismissError ? (
            <button type="button" className="banner__close" aria-label="Закрыть ошибку" onClick={onDismissError}>
              <CloseIcon />
            </button>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <div role="status" className="banner banner--notice notice">
          <span className="banner__text">{notice}</span>
          <button type="button" className="banner__close" aria-label="Закрыть уведомление" onClick={() => onDismissNotice?.()}>
            <CloseIcon />
          </button>
        </div>
      ) : null}
      {visible.length > 0 ? (
        <section className="notifications" aria-label="Уведомления">
          {visible.map((item) => {
            const attachmentFallback = renderAttachmentsFallback(item);
            return (
              <div className={`notification toast toast--${item.priority ?? 'normal'}`} key={item.id}>
                <BellIcon size={14} className="toast__icon" />
                <div className="toast__body">
                  {(item.channel_name || item.author_name || item.thread_title) ? (
                    <div className="toast__meta">
                      {item.channel_name ? <span className="toast__channel">{item.channel_name}</span> : null}
                      {item.author_name ? <span className="toast__author">{item.author_name}</span> : null}
                      {item.thread_title ? <span className="toast__thread">{item.thread_title}</span> : null}
                    </div>
                  ) : null}
                  {item.title ? <strong className="toast__title">{item.title}</strong> : null}
                  {item.title && (item.body || attachmentFallback) ? ' — ' : ''}
                  {item.body || attachmentFallback}
                </div>
                <button type="button" className="toast__dismiss" aria-label="Скрыть уведомление" onClick={() => onDismiss?.(item.id)}>
                  <CloseIcon />
                </button>
              </div>
            );
          })}
        </section>
      ) : null}
    </div>
  );
}

export default NotificationStack;
