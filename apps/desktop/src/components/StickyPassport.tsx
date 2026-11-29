import type { Passport } from '../api';

export type ExtendedPassport = Passport & {
  owner?: string | null;
  next_step?: string | null;
  tags?: string[];
  points?: string[];
  channel_id?: string | null;
  is_alert?: boolean | number;
  is_muted?: boolean | number;
};

interface Props {
  passport: ExtendedPassport | null;
  isAlert?: boolean;
  isMuted?: boolean;
  enriching?: boolean;
  onSummarize?: () => void;
  onOpenPassport: () => void;
}

export default function StickyPassport({ passport, isAlert, isMuted, enriching, onSummarize, onOpenPassport }: Props) {
  if (!passport) {
    return (
      <section
        className="sticky-passport passport-sticky"
        data-testid="sticky-passport"
        data-sticky="true"
        aria-label="Sticky Passport"
      >
        <p className="empty">Выберите тред</p>
      </section>
    );
  }

  const locked = Boolean(passport.title_locked);
  const place = passport.is_dm
    ? passport.resolved_display_name ?? 'Личные сообщения'
    : passport.channel_name ?? 'канал';
  const summary = passport.next_step || passport.gist || 'Сводка пока не построена';

  return (
    <section
      className="sticky-passport passport-sticky"
      data-testid="sticky-passport"
      data-sticky="true"
      aria-label="Sticky Passport"
    >
      <div className="sticky-passport-row">
        <span
          className="lock-icon"
          data-testid="sticky-lock-icon"
          aria-label={locked ? 'Заголовок защищён' : 'Заголовок открыт'}
        >
          {locked ? '🔒' : '🔓'}
        </span>
        <strong className="sticky-passport-title" data-testid="sticky-passport-title">
          {passport.title || 'Без названия'}
        </strong>
        <span className="status" data-testid="sticky-passport-status">{passport.status}</span>
        {isAlert && (
          <span className="badge badge-alert" data-testid="sticky-alert-badge">ALERT</span>
        )}
        {isMuted && (
          <span className="badge badge-muted" data-testid="sticky-mute-badge">MUTE</span>
        )}
        {onSummarize && (
          <button type="button" data-testid="summarize-thread-btn" disabled={enriching} onClick={onSummarize}>
            {enriching ? 'Саммаризация…' : 'Саммаризировать'}
          </button>
        )}
        <button type="button" onClick={onOpenPassport}>
          Паспорт треда
        </button>
      </div>
      <div className="sticky-passport-meta">
        <span data-testid="sticky-passport-place">{place}</span>
        <span className="sticky-passport-gist" data-testid="sticky-passport-gist">{summary}</span>
      </div>
    </section>
  );
}
