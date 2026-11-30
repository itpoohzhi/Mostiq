import { useEffect, useState } from 'react';
import type { Passport } from '../api';

interface Props {
  passport: Passport | null;
  busy: boolean;
  onSave: (patch: Partial<Passport>) => void;
  onEnrich: () => void;
  onExplain: () => void;
}

// Sticky-паспорт треда: ручное имя защищено title_locked/title_source='manual'.
export default function ThreadPassport({ passport, busy, onSave, onEnrich, onExplain }: Props) {
  const [draft, setDraft] = useState('');
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    if (!passport) return;
    setDraft(passport.title ?? '');
    setLocked(Boolean(passport.title_locked));
  }, [passport?.thread_id, passport?.title, passport?.title_locked]);

  if (!passport) {
    return (
      <section className="passport passport-sticky" data-testid="thread-passport" data-sticky="true">
        <p className="empty">Выберите тред</p>
      </section>
    );
  }

  const dirty = draft !== passport.title;
  const place = passport.is_dm
    ? passport.resolved_display_name ?? 'Личные сообщения'
    : passport.channel_name ?? 'канал';

  return (
    <section
      className="passport passport-sticky"
      data-testid="thread-passport"
      data-sticky="true"
      aria-label="Thread Passport"
    >
      <div className="passport-row">
        <input
          className="passport-title"
          aria-label="Заголовок треда"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setLocked(true);
          }}
        />
        <button
          type="button"
          className="lock"
          aria-label="Замок заголовка"
          aria-pressed={locked}
          onClick={() => {
            const next = !locked;
            setLocked(next);
            onSave({ title_locked: next ? 1 : 0 });
          }}
        >
          {locked ? '🔒' : '🔓'}
        </button>
        <button type="button" onClick={() => onSave({ title: draft, title_locked: 1, title_source: 'manual' })} disabled={!dirty}>
          Сохранить
        </button>
        <button type="button" onClick={onEnrich} disabled={busy}>
          AI Enrich
        </button>
        <button type="button" onClick={onExplain}>
          Explain
        </button>
      </div>
      <div className="passport-meta">
        <span className="status" data-testid="passport-status">{passport.status}</span>
        <span data-testid="passport-place">{place}</span>
        <span className="muted-text">title_source: {passport.title_source}</span>
        {busy && <span className="muted-text">обогащаю…</span>}
        {passport.enriched_at && <span className="muted-text">enriched: {passport.enriched_at}</span>}
      </div>
      {locked && (
        <p className="lock-hint" data-testid="title-lock-hint">
          Заголовок защищён (title_locked=1) — LLM его не перезапишет
        </p>
      )}
      <p className="gist" data-testid="passport-gist">{passport.gist || 'Gist пока не построен'}</p>
      <ul className="pains" data-testid="passport-pains">
        {(passport.pains ?? []).map((pain) => (
          <li key={pain}>{pain}</li>
        ))}
      </ul>
    </section>
  );
}
