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
  const firstLine = raw.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  const cleaned = firstLine.replace(/^(Error|TypeError|SyntaxError|ReferenceError|RangeError):\s*/i, '').trim();
  return cleaned || 'Произошёл сбой при обращении к сервису';
}

function formatLiveSummary(item: NotificationToastItem): string {
  const parts = [item.channel_name, item.author_name, item.thread_title ?? item.title, item.body]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0);
  return parts.join(': ');
}

function parseNotificationTs(raw: string | number | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : -Infinity;
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num)) return num;
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  }
  return -Infinity;
}

function pickLatestNotification(items: NotificationToastItem[]): NotificationToastItem | null {
  if (items.length === 0) return null;
  let best = items[0];
  let bestTs = parseNotificationTs(best.created_at);
  for (let i = 1; i < items.length; i += 1) {
    const cur = items[i];
    const ts = parseNotificationTs(cur.created_at);
    if (ts > bestTs) {
      best = cur;
      bestTs = ts;
    }
  }
  return best;
}

export const NotificationStack: FC<NotificationStackProps> = ({
  notifications = [],
  error,
  notice,
  onRetry,
  onDismissError,
  onDismissNotice,
}) => {
  const latestNotification = pickLatestNotification(notifications);

  if (!error && !notice && !latestNotification) {
    return null;
  }

  return (
    <div className="notification-stack">
      {error ? (
        <div className="banner banner--error" role="alert">
          <AlertTriangleIcon size={16} className="banner__icon" />
          <span className="banner__text">{formatErrorMessage(error)}</span>
          {onRetry ? (
            <button
              type="button"
              className="banner__action"
              data-testid="retry-app-btn"
              onClick={onRetry}
            >
              Повторить
            </button>
          ) : null}
          {onDismissError ? (
            <button
              type="button"
              className="banner__close"
              aria-label="Закрыть ошибку"
              onClick={onDismissError}
            >
              ×
            </button>
          ) : null}
        </div>
      ) : null}
      {notice ? (
        <div className="banner banner--notice" role="status">
          <span className="banner__text">{notice}</span>
          {onDismissNotice ? (
            <button
              type="button"
              className="banner__close"
              aria-label="Закрыть уведомление"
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
