interface TriageBarProps {
  status?: string;
  pinned?: boolean;
  needsReplyReason?: string | null;
  onTriage: (action: string) => void;
}

export default function TriageBar({ status, pinned, needsReplyReason, onTriage }: TriageBarProps) {
  const isAnswered = status === 'answered';
  const isSkipped = status === 'no_reply_needed';
  const isClosed = isAnswered || isSkipped || status === 'done' || status === 'snoozed';

  const explainText = isAnswered
    ? '✓ Отмечено: вы ответили'
    : isSkipped
      ? '✕ Отмечено: ответ не требуется'
      : needsReplyReason
        ? `Почему в «Нужен ответ»: ${needsReplyReason}`
        : 'Обычный тред канала (без пинга, ЛС или ответа вам)';

  return (
    <div className="triage-actions-wrap">
      <div className="triage-actions">
        <button
          type="button"
          data-testid="triage-answered-btn"
          className={isAnswered ? 'triage-btn-active' : undefined}
          onClick={() => onTriage('answered')}
        >
          Ответил
        </button>
        <button
          type="button"
          data-testid="triage-no-reply-btn"
          className={isSkipped ? 'triage-btn-active' : undefined}
          onClick={() => onTriage('no_reply_needed')}
        >
          Ответ не требуется
        </button>
        {isClosed && (
          <button type="button" data-testid="triage-reopen-btn" onClick={() => onTriage('reopen')}>
            Вернуть в триаж
          </button>
        )}
        <button type="button" onClick={() => onTriage('done')}>Готово</button>
        <button type="button" onClick={() => onTriage('snooze')}>Отложить</button>
        <button type="button" onClick={() => onTriage(pinned ? 'unpin' : 'pin')}>
          {pinned ? 'Открепить' : 'Закрепить'}
        </button>
      </div>
      <div className="triage-reason" data-testid="triage-reply-reason">{explainText}</div>
    </div>
  );
}
