interface TriageBarProps {
  threadId: string;
  mmUrl?: string;
  status?: string;
  pinned?: boolean;
  lastIsMe?: boolean;
  needsReplyReason?: string | null;
  postsCount?: number;
  onTriage: (action: string) => void;
}

function parseMmOrigin(mmUrl: string): string {
  try {
    if (!mmUrl) return '';
    const u = new URL(mmUrl);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch {
    return '';
  }
}

export default function TriageBar({
  threadId, mmUrl = '', status, pinned, lastIsMe, needsReplyReason, postsCount, onTriage,
}: TriageBarProps) {
  const isSkipped = status === 'no_reply_needed';
  const isAnswered = status === 'answered' && !needsReplyReason;
  const showReplyButtons = !lastIsMe && !isAnswered && !isSkipped;
  const isClosed = isAnswered || isSkipped || status === 'done' || status === 'snoozed';
  const mmOrigin = parseMmOrigin(mmUrl);

  const openThread = () => {
    if (!mmOrigin) return;
    const targetUrl = `${mmOrigin}/_redirect/pl/${encodeURIComponent(threadId)}`;
    const bridge = (window as unknown as { mostiq?: { openExternalSafe?: (url: string) => Promise<unknown> } }).mostiq;
    if (bridge?.openExternalSafe) void bridge.openExternalSafe(targetUrl);
  };

  const explainText = lastIsMe
    ? '✓ Вы уже ответили — отметка не требуется'
    : isSkipped
      ? '✕ Отмечено: ответ не требуется'
      : needsReplyReason
        ? `Почему в «Нужен ответ»: ${needsReplyReason}`
        : isAnswered
          ? '✓ Отмечено: вы ответили'
          : 'Обычный тред канала (без пинга, ЛС или ответа вам)';

  return (
    <div className="triage-actions-wrap">
      <div className="triage-actions">
        {showReplyButtons && (
          <>
            <button type="button" data-testid="triage-answered-btn" onClick={() => onTriage('answered')}>Ответил</button>
            <button type="button" data-testid="triage-no-reply-btn" onClick={() => onTriage('no_reply_needed')}>Ответ не требуется</button>
          </>
        )}
        {isClosed && !lastIsMe && (
          <button type="button" data-testid="triage-reopen-btn" onClick={() => onTriage('reopen')}>Вернуть в триаж</button>
        )}
        <button type="button" onClick={() => onTriage('done')}>Готово</button>
        <button type="button" onClick={() => onTriage('snooze')}>Отложить</button>
        <button type="button" onClick={() => onTriage(pinned ? 'unpin' : 'pin')}>{pinned ? 'Открепить' : 'Закрепить'}</button>
        <button type="button" data-testid="triage-open-mm-btn" disabled={!mmOrigin} onClick={openThread}>Открыть в MM ↗</button>
        {postsCount != null && <span className="muted-text triage-thread-badge">Тред · {postsCount} сообщ.</span>}
      </div>
      <div className="triage-reason" data-testid="triage-reply-reason">{explainText}</div>
    </div>
  );
}
