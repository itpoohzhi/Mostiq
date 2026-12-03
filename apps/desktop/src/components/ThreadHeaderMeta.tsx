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
}

export function ThreadHeaderMeta({
  place, canOpenChannel, onOpenPlace, fixedTitle, lastPostAt = 0, postsCount,
}: ThreadHeaderMetaProps) {
  const activity = lastPostAt > 0 ? activityFormatter.format(new Date(lastPostAt)) : '';

  return (
    <div className="thread-header-meta" data-testid="thread-header-meta">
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
  );
}
