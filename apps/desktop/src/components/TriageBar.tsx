import { BellOffIcon, CheckIcon, ExternalLinkIcon } from './icons';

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

  const explain = lastIsMe
    ? { icon: 'check' as const, text: 'Вы уже ответили — отметка не требуется' }
    : isSkipped
      ? { icon: 'muted' as const, text: 'Отмечено: ответ не требуется' }
      : needsReplyReason
        ? { text: `Почему в «Нужен ответ»: ${needsReplyReason}` }
        : isAnswered
          ? { icon: 'check' as const, text: 'Отмечено: вы ответили' }
          : { text: 'Обычный тред канала (без пинга, ЛС или ответа вам)' };

  return (
    <div className="triage-actions-wrap">
      <div className="triage-actions">
        {showReplyButtons && (
          <>
            <button type="button" className="btn-primary" data-testid="triage-answered-btn" onClick={() => onTriage('answered')}>Ответил</button>
            <button type="button" className="btn-secondary" data-testid="triage-no-reply-btn" onClick={() => onTriage('no_reply_needed')}>Ответ не требуется</button>
          </>
        )}
        {isClosed && !lastIsMe && (
          <button type="button" className="btn-secondary" data-testid="triage-reopen-btn" onClick={() => onTriage('reopen')}>Вернуть в триаж</button>
        )}
        <button type="button" className="btn-secondary" onClick={() => onTriage('done')}>Готово</button>
        <button type="button" className="btn-secondary" onClick={() => onTriage('snooze')}>Отложить</button>
        <button type="button" className="btn-secondary" onClick={() => onTriage(pinned ? 'unpin' : 'pin')}>{pinned ? 'Открепить' : 'Закрепить'}</button>
        <button
          type="button"
          className="btn-secondary"
          data-testid="triage-open-mm-btn"
          disabled={!mmOrigin}
          title={!mmOrigin ? 'URL Mattermost не настроен' : 'Открыть тред в Mattermost'}
          onClick={openThread}
        >
          <span>Открыть в MM</span>
          <ExternalLinkIcon size={14} />
        </button>
        {postsCount != null && (
          <span className="muted-text triage-thread-badge tabular-nums" style={{ fontVariantNumeric: 'tabular-nums' }}>
            Тред · {postsCount} сообщ.
          </span>
        )}
      </div>
      <div className="triage-reason" data-testid="triage-reply-reason">
        {explain.icon === 'check' && <CheckIcon size={14} />}
        {explain.icon === 'muted' && <BellOffIcon size={14} />}
        <span>{explain.text}</span>
      </div>
    </div>
  );
}
