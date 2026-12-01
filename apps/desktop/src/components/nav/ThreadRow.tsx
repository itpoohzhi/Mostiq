import { memo, type ReactNode } from 'react';
import { type ThreadSummary } from '../../api';
import { displayChannelLabel, displayThreadTitle, isRawTechnicalId } from '../../lib/displayLabel';
import { formatThreadStatusLabel, type ThreadStatusTone } from '../../lib/statusLabels';
import { AlertTriangleIcon, BellOffIcon, CheckIcon, HashIcon, MessageSquareIcon, PinIcon } from '../icons';

type PillIcon = 'bell-off' | 'message' | 'alert' | 'pin' | 'check';
interface ReplyPill { cls: string; tone: ThreadStatusTone; icon: PillIcon; text: string; title?: string }
const NEEDS_REPLY_CODE_MAP: Record<string, { icon: PillIcon; text: string }> = {
  direct: { icon: 'message', text: 'ЛС' },
  mention: { icon: 'alert', text: 'Пинг @вы' },
  reply_to_me: { icon: 'message', text: 'Ответ вам' },
  manual: { icon: 'pin', text: 'Вручную' },
};

function formatReplyPill(thread: ThreadSummary): ReplyPill | null {
  if (thread.triage_status === 'no_reply_needed' || thread.status === 'no_reply_needed' || thread.status === 'not_needed') {
    const meta = formatThreadStatusLabel('no_reply_needed');
    return { cls: 'reply-pill skip', tone: meta.tone, icon: 'bell-off', text: meta.label };
  }
  if (thread.needs_reply_reason && thread.needs_reply !== false) {
    const meta = formatThreadStatusLabel('needs_reply');
    const mapped = thread.needs_reply_code ? NEEDS_REPLY_CODE_MAP[thread.needs_reply_code] : undefined;
    return { cls: 'reply-pill wait', tone: meta.tone, icon: mapped?.icon ?? 'alert', text: mapped?.text ?? meta.label, title: thread.needs_reply_reason };
  }
  if (thread.triage_status === 'answered' || thread.status === 'answered' || thread.status === 'replied') {
    const meta = formatThreadStatusLabel('answered');
    return { cls: 'reply-pill mine', tone: meta.tone, icon: 'check', text: meta.label };
  }
  if (thread.last_is_me) {
    const meta = formatThreadStatusLabel('replied');
    return { cls: 'reply-pill mine', tone: meta.tone, icon: 'check', text: 'Вы ответили' };
  }
  if (thread.status === 'needs_reply' || thread.status === 'waiting') {
    const meta = formatThreadStatusLabel(thread.status);
    return { cls: 'reply-pill wait', tone: meta.tone, icon: 'alert', text: meta.label };
  }
  return null;
}

function PillIconView({ icon }: { icon: PillIcon }) {
  if (icon === 'bell-off') return <BellOffIcon size={11} aria-hidden />;
  if (icon === 'message') return <MessageSquareIcon size={11} aria-hidden />;
  if (icon === 'pin') return <PinIcon size={11} aria-hidden />;
  if (icon === 'check') return <CheckIcon size={11} aria-hidden />;
  return <AlertTriangleIcon size={11} aria-hidden />;
}

function formatTimestamp(value?: number | null): { dateTime: string; label: string } | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value < 1e12 ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return null;
  return {
    dateTime: date.toISOString(),
    label: date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
  };
}

interface ThreadRowProps {
  thread: ThreadSummary;
  selected: boolean;
  onSelect: (id: string) => void;
  rightActionSlot?: ReactNode;
}

export const ThreadRowItem = memo(function ThreadRowItem({ thread, selected, onSelect, rightActionSlot }: ThreadRowProps) {
  const pill = formatReplyPill(thread);
  const title = displayThreadTitle({
    title: isRawTechnicalId(thread.title) ? thread.resolved_display_name : thread.title,
    preview: thread.preview,
    is_dm: thread.is_dm,
  });
  const timestamp = formatTimestamp(thread.last_post_at ?? thread.last_ts);
  const cleanPreview = thread.preview && !isRawTechnicalId(thread.preview) ? thread.preview : '';
  const unread = thread.unread ?? thread.unread_count ?? 0;

  return (
    <div className={selected ? 'rail-row thread-item thread-item-active' : 'rail-row thread-item'}>
      <button type="button" className="rail-row__open" aria-current={selected} onClick={() => onSelect(thread.id)}>
        <span className="thread-title">{title}</span>
        <span className="thread-meta-row">
          <span className="thread-meta">
            {thread.is_dm ? (
              <><MessageSquareIcon size={12} aria-hidden /><span>ЛС</span><span aria-hidden="true"> · </span><span>{displayChannelLabel(thread)}</span></>
            ) : (
              <><HashIcon size={12} aria-hidden /><span>{displayChannelLabel(thread)}</span></>
            )}
            {timestamp && (
              <>
                <span aria-hidden="true"> · </span>
                <time className="tabular-nums" dateTime={timestamp.dateTime} title={timestamp.dateTime}>{timestamp.label}</time>
              </>
            )}
          </span>
          {pill && (
            <span className={pill.cls} title={pill.title}>
              <span className={`status-dot status-dot--${pill.tone}`} aria-hidden="true" />
              <PillIconView icon={pill.icon} />
              <span>{pill.text}</span>
            </span>
          )}
        </span>
        {cleanPreview ? (
          <span className="thread-preview">
            {thread.last_is_me && !cleanPreview.startsWith('Вы:') ? `Вы: ${cleanPreview}` : cleanPreview}
          </span>
        ) : null}
        {unread > 0 ? <span className="badge tabular-nums">{unread}</span> : null}
      </button>
      <div className="rail-row__actions">{rightActionSlot ?? null}</div>
    </div>
  );
});
