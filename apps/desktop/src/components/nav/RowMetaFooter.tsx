import { memo, type ReactNode } from 'react';

export interface RowMetaFooterProps {
  rowId: string;
  placeLabel?: string | null;
  placeTestId?: string;
  pillNode?: ReactNode;
  timeLabel?: string | null;
  timeDateTime?: string | null;
  timeClassName?: string;
  unread?: number;
  replyCount?: number;
}

/**
 * UX v5 REQ-01: нижняя строка карточки левой панели.
 * Слева — источник (ЛС/#канал) и reply-pill, справа — дата/время и счётчик непрочитанных.
 * Только <span>/<time>: ноль кнопок, чтобы не создавать вложенные <button>.
 */
export const RowMetaFooter = memo(function RowMetaFooter({
  rowId, placeLabel, placeTestId, pillNode, timeLabel, timeDateTime, timeClassName, unread = 0, replyCount = 0,
}: RowMetaFooterProps) {
  return (
    <span className="thread-meta-row rail-row__meta-footer">
      <span className="thread-meta row-meta__left">
        {placeLabel ? <span className="thread-place-chip" data-testid={placeTestId}>{placeLabel}</span> : null}
        {pillNode}
      </span>
      <span className="row-stamp" data-testid={`row-stamp-${rowId}`}>
        {timeLabel && timeDateTime ? (
          <time className={timeClassName || 'tabular-nums'} dateTime={timeDateTime} title={timeDateTime}>{timeLabel}</time>
        ) : null}
        {replyCount > 0 && <span aria-label={`Ответов: ${replyCount}`}>{replyCount}</span>}
        {unread > 0 ? <span className="badge tabular-nums" aria-label={`Непрочитано: ${unread}`}>{unread}</span> : null}
      </span>
    </span>
  );
});
