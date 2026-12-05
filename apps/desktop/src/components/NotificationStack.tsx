import { useEffect, useState, type FC, type MouseEvent, type ReactNode } from 'react';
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
  noticeAutoDismissMs?: number;
  onRetry?: () => void;
  onDismissError?: () => void;
  onDismissNotice?: () => void;
  onOpenExternal?: (url: string) => void;
}

function safeExternalUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const MAX_DISPLAY_URL = 42;

/** Голый URL → `host/path` (≤42 символов), иначе `host/…`; полный URL уходит в title. */
function shortenDisplayUrl(href: string): string {
  try {
    const u = new URL(href);
    if (u.protocol === 'mailto:') return u.pathname;
    const full = `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`;
    return full.length > MAX_DISPLAY_URL ? `${u.hostname}/…` : full;
  } catch {
    return href.slice(0, MAX_DISPLAY_URL);
  }
}

function renderLink(key: number, href: string, label: ReactNode, open?: (url: string) => void, title?: string): ReactNode {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (open) { e.preventDefault(); open(href); }
  };
  return <a key={key} href={href} title={title} onClick={onClick}>{label}</a>;
}

/** Убирает inline-Markdown маркеры для aria-live (аналог stripToastMarkdown). */
function stripInlineMarkdown(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)\s]*\)/g, '$1')
    .replace(/(`|\*\*|~~)([^`*~]+)\1/g, '$2')
    .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?=[^\w*]|$)/g, '$1$2')
    .replace(/(^|[^\w_])_([^_\s][^_\n]*?)_(?=[^\w_]|$)/g, '$1$2');
}

function renderToastInlineNodes(text: string, onOpenExternal?: (url: string) => void): ReactNode[] {
  const tokenRe = /(`[^`]+`|\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\s][^*\n]*?\*|(?<![\w_])_[^_\s][^_\n]*?_(?![\w_])|https?:\/\/[^\s)]+|mailto:[^\s)]+)/g;
  const out: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const tok = match[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      out.push(<code key={idx++}>{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      out.push(<strong key={idx++}>{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith('~~') && tok.endsWith('~~')) {
      out.push(<del key={idx++}>{tok.slice(2, -2)}</del>);
    } else if ((tok.startsWith('*') && tok.endsWith('*')) || (tok.startsWith('_') && tok.endsWith('_'))) {
      out.push(<em key={idx++}>{tok.slice(1, -1)}</em>);
    } else if (tok.startsWith('[')) {
      const m = tok.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      const href = m ? safeExternalUrl(m[2]) : null;
      if (m && href) {
        out.push(renderLink(idx++, href, m[1], onOpenExternal));
      } else {
        out.push(m ? m[1] : tok);
      }
    } else {
      const href = safeExternalUrl(tok);
      if (href) {
        out.push(renderLink(idx++, href, shortenDisplayUrl(href), onOpenExternal, href));
      } else {
        out.push(tok);
      }
    }
    last = match.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function formatErrorMessage(raw: string): string {
  const firstLine = raw.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  const cleaned = firstLine.replace(/^(Error|TypeError|SyntaxError|ReferenceError|RangeError):\s*/i, '').trim();
  return cleaned || 'Произошёл сбой при обращении к сервису';
}

function formatLiveSummary(item: NotificationToastItem): string {
  const parts = [item.channel_name, item.author_name, item.thread_title ?? item.title, item.body]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0);
  return stripInlineMarkdown(parts.join(': '));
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
  noticeAutoDismissMs = 0,
  onRetry,
  onDismissError,
  onDismissNotice,
  onOpenExternal,
}) => {
  const [paused, setPaused] = useState(false);
  const latestNotification = pickLatestNotification(notifications);

  useEffect(() => {
    // Error-тосты sticky: таймер ставится только для обычных notice при заданном noticeAutoDismissMs.
    if (!notice || !onDismissNotice || noticeAutoDismissMs <= 0 || paused) return undefined;
    const timer = window.setTimeout(onDismissNotice, noticeAutoDismissMs);
    return () => window.clearTimeout(timer);
  }, [notice, noticeAutoDismissMs, onDismissNotice, paused]);

  if (!error && !notice && !latestNotification) {
    return null;
  }

  return (
    <div
      className="notification-stack"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      {error ? (
        <div className="banner banner--error" role="alert" data-sticky="true">
          <AlertTriangleIcon size={16} className="banner__icon" />
          <span className="banner__text">{renderToastInlineNodes(formatErrorMessage(error), onOpenExternal)}</span>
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
          <span className="banner__text">{renderToastInlineNodes(notice, onOpenExternal)}</span>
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
