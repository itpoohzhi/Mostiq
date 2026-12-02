import type { FC } from 'react';
import type { NotificationItem } from '../api';
import { AlertTriangleIcon } from './icons';

export interface NotificationAttachment {
  title?: string;
  text?: string;
  pretext?: string;
  fallback?: string;
  [key: string]: unknown;
}

export interface NotificationToastItem extends Partial<NotificationItem> {
  id: string;
  channel_name?: string;
  author_name?: string;
  thread_title?: string;
  title?: string;
  body?: string;
  attachments?: NotificationAttachment[];
  created_at?: string | number;
}

export interface NotificationStackProps {
  notifications?: NotificationToastItem[];
  onDismiss?: (id: string) => void;
  error?: string | null;
  notice?: string | null;
  onRetry?: () => void;
  onDismissError?: () => void;
  onDismissNotice?: () => void;
}

function formatErrorMessage(raw: string): string {
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : 'Unexpected error';
}

function formatLiveSummary(item: NotificationToastItem): string {
  const parts = [item.channel_name, item.author_name, item.thread_title ?? item.title, item.body]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0);
  return parts.join(': ');
}

export const NotificationStack: FC<NotificationStackProps> = ({
  notifications = [],
  error,
  notice,
  onRetry,
  onDismissError,
  onDismissNotice,
}) => {
  const latestNotification = notifications.length > 0 ? notifications[notifications.length - 1] : null;

  if (!error && !notice && !latestNotification) {
    return null;
  }

  return (
    <div className="notification-stack">
      {error ? (
        <div className="banner banner--error" role="alert">
          <AlertTriangleIcon size={16} className="banner__icon" />
          <span className="banner__text">{formatErrorMessage(error)}</span>
          <div className="banner__actions">
            {onRetry ? (
              <button
                type="button"
                className="banner__btn retry-app-btn"
                data-testid="retry-app-btn"
                onClick={onRetry}
              >
                Retry
              </button>
            ) : null}
            {onDismissError ? (
              <button
                type="button"
                className="banner__dismiss"
                aria-label="Dismiss error"
                onClick={onDismissError}
              >
                ×
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {notice ? (
        <div className="banner banner--notice" role="status">
          <span className="banner__text">{notice}</span>
          {onDismissNotice ? (
            <button
              type="button"
              className="banner__dismiss"
              aria-label="Dismiss notice"
              onClick={onDismissNotice}
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}
      {latestNotification ? (
        <div className="sr-only" aria-live="polite" data-testid="notification-live-region">
          {formatLiveSummary(latestNotification)}
        </div>
      ) : null}
    </div>
  );
};

export default NotificationStack;
