import type { ReactNode } from 'react';
import { buildThreadCountLabel } from './threadHeaderModel';

const activityFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
});

export interface ThreadHeaderMetaProps {
  place: string;
  canOpenChannel: boolean;
  onOpenPlace?: () => void;
  fixedTitle: boolean;
  lastPostAt?: number;
  postsCount?: number;
  /** Критичный статус и бейджи ALERT/MUTE — слева, рядом с местом. */
  badges?: ReactNode;
}

/** Нижняя строка шапки: слева место и бейджи, справа источник заголовка, время и счётчик. */
export function ThreadHeaderMeta({
  place, canOpenChannel, onOpenPlace, fixedTitle, lastPostAt = 0, postsCount, badges,
}: ThreadHeaderMetaProps) {
  const activity = lastPostAt > 0 ? activityFormatter.format(new Date(lastPostAt)) : '';

  return (
    <div className="thread-header-meta" data-testid="thread-header-meta">
      <div className="thread-header-meta__left">
        {canOpenChannel ? (
          <button
            type="button"
            className="thread-header-place thread-header-place-btn"
            data-testid="thread-header-place"
            title={`Перейти в ${place}`}
            onClick={onOpenPlace}
          >
            {place}
          </button>
        ) : (
          <span className="thread-header-place status-pill status-pill--neutral" data-testid="thread-header-place" title={place}>
            {place}
          </span>
        )}
        {badges}
      </div>
      <div className="thread-header-meta__right">
        <span
          className="thread-header-source status-pill status-pill--neutral"
          data-testid="thread-header-source"
          title={fixedTitle ? 'Заголовок зафиксирован' : 'Автоматический заголовок'}
        >
          {fixedTitle ? 'зафиксирован' : 'auto'}
        </span>
        {activity && (
          <time className="thread-header-activity muted-text" data-testid="thread-header-activity" dateTime={new Date(lastPostAt).toISOString()}>
            {activity}
          </time>
        )}
        {postsCount != null && (
          <span
            className="thread-header-count thread-count-chip tabular-nums"
            data-testid="thread-header-count"
            title={buildThreadCountLabel(postsCount) ?? undefined}
          >
            • {postsCount} сообщ.
          </span>
        )}
      </div>
    </div>
  );
}
