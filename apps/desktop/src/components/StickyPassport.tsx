import { useEffect, useState } from 'react';
import type { Passport } from '../api';
import { displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { formatThreadStatusLabel } from '../lib/statusLabels';
import { AlertTriangleIcon, BellOffIcon, CopyIcon, HashIcon, LockIcon, MessageSquareIcon, UnlockIcon } from './icons';

export type ExtendedPassport = Passport & {
  owner?: string | null;
  next_step?: string | null;
  tags?: string[];
  points?: string[];
  channel_id?: string | null;
  is_alert?: boolean | number;
  is_muted?: boolean | number;
  llm_model?: string | null;
  updated_at?: string | number | null;
};

interface Props {
  passport: ExtendedPassport | null;
  isAlert?: boolean;
  isMuted?: boolean;
  enriching?: boolean;
  onSummarize?: () => void;
  onOpenPassport: () => void;
}

function formatTimestamp(value?: string | number | null): { dateTime: string; label: string } | null {
  if (value == null || value === '') return null;
  const raw = typeof value === 'number' ? value : /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
  if (raw !== null && raw <= 0) return null;
  const date = raw !== null ? new Date(raw < 1e12 ? raw * 1000 : raw) : new Date(value);
  if (Number.isNaN(date.getTime())) return { dateTime: String(value), label: String(value) };
  return {
    dateTime: date.toISOString(),
    label: date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
  };
}

export default function StickyPassport({ passport, isAlert, isMuted, enriching, onSummarize, onOpenPassport }: Props) {
  const [copied, setCopied] = useState(false);

  useEffect(() => { setCopied(false); }, [passport?.thread_id]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!passport) {
    return (
      <section className="sticky-passport passport-sticky" data-testid="sticky-passport" data-sticky="true" aria-label="Sticky Passport">
        <p className="empty">Выберите тред</p>
      </section>
    );
  }

  const locked = Boolean(passport.title_locked);
  const title = displayThreadTitle({ passport_title: passport.title, is_dm: passport.is_dm });
  const statusMeta = formatThreadStatusLabel(passport.status);
  const place = displayChannelLabel(passport);
  const summary = passport.gist || passport.next_step || 'Авто-паспорт сформирован по треду';
  const participants = passport.participants?.length ? passport.participants.join(', ') : '';
  const timestamp = formatTimestamp(passport.updated_at ?? passport.enriched_at);
  const alertActive = Boolean(isAlert ?? passport.is_alert);
  const mutedActive = Boolean(isMuted ?? passport.is_muted);

  const handleCopyId = async () => {
    try {
      await navigator.clipboard?.writeText(passport.thread_id);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
    setCopied(true);
  };

  return (
    <section className="sticky-passport passport-sticky" data-testid="sticky-passport" data-sticky="true" aria-label="Sticky Passport">
      <div className="sticky-passport-row">
        <span className="lock-icon" data-testid="sticky-lock-icon" aria-label={locked ? 'Заголовок защищён' : 'Заголовок открыт'} title={locked ? 'Заголовок защищён' : 'Заголовок открыт'}>
          {locked ? <LockIcon size={14} /> : <UnlockIcon size={14} />}
        </span>
        <strong className="sticky-passport-title" data-testid="sticky-passport-title">{title}</strong>
        {alertActive && (
          <span className="badge badge-alert alert-badge" data-testid="sticky-alert-badge">
            <AlertTriangleIcon size={12} /><span>ALERT</span>
          </span>
        )}
        {mutedActive && (
          <span className="badge badge-muted muted-badge" data-testid="sticky-mute-badge">
            <BellOffIcon size={12} /><span>MUTE</span>
          </span>
        )}
        <span className="sticky-passport-actions">
          <span className={`status-pill status-pill--${statusMeta.tone}`} data-testid="sticky-passport-status">{statusMeta.label}</span>
          {onSummarize && (
            <button type="button" className="btn-secondary" data-testid="summarize-thread-btn" disabled={enriching} title={enriching ? 'Идёт саммаризация треда' : undefined} onClick={onSummarize}>
              {enriching ? 'Саммаризация…' : 'Саммаризировать'}
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onOpenPassport}>Паспорт треда</button>
        </span>
      </div>
      <div className="sticky-passport-meta">
        <span className="sticky-passport-place" data-testid="sticky-passport-place">
          {passport.is_dm ? <MessageSquareIcon size={12} /> : <HashIcon size={12} />}<span>{place}</span>
        </span>
        {participants && (<><span aria-hidden="true"> · </span><span className="muted-text">Участники: {participants}</span></>)}
        {timestamp && (<><span aria-hidden="true"> · </span><time className="muted-text" dateTime={timestamp.dateTime} title={timestamp.dateTime}>{timestamp.label}</time></>)}
      </div>
      {passport.next_step && (
        <div className="sticky-next-step">Следующий шаг: {passport.next_step}</div>
      )}
      <div className="sticky-passport-gist" data-testid="sticky-passport-gist">{summary}</div>
      <details className="tech-details">
        <summary>Технические сведения</summary>
        <div className="tech-details-body">
          <span>thread_id: <code className="mono" style={{ fontFamily: 'var(--font-mono)' }}>{passport.thread_id}</code></span>
          {passport.channel_id && <span>channel_id: <code className="mono" style={{ fontFamily: 'var(--font-mono)' }}>{passport.channel_id}</code></span>}
          <button type="button" className="btn-secondary" data-testid="copy-thread-id-btn" onClick={handleCopyId}>
            <CopyIcon size={12} /><span>{copied ? 'ID скопирован' : 'Копировать ID'}</span>
          </button>
        </div>
      </details>
    </section>
  );
}
