import { useEffect, useState } from 'react';
import type { ExtendedPassport } from './StickyPassport';

interface Props {
  passport: ExtendedPassport | null;
  busy: boolean;
  onSave: (patch: Record<string, unknown>) => void;
  onEnrich: () => void;
}

const STATUSES = ['needs_reply', 'active', 'waiting', 'done', 'snoozed', 'open'];

function toList(value?: string[] | string | null): string[] {
  if (Array.isArray(value)) return value.map((item) => item.trim()).filter(Boolean);
  if (typeof value === 'string') {
    return value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function splitInput(raw: string, separator: RegExp): string[] {
  return raw.split(separator).map((item) => item.trim()).filter(Boolean);
}

export default function PassportPanel({ passport, busy, onSave, onEnrich }: Props) {
  const [title, setTitle] = useState('');
  const [locked, setLocked] = useState(false);
  const [status, setStatus] = useState('needs_reply');
  const [owner, setOwner] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [gist, setGist] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [pointsText, setPointsText] = useState('');

  useEffect(() => {
    if (!passport) return;
    setTitle(passport.title ?? '');
    setLocked(Boolean(passport.title_locked));
    setStatus(passport.status ?? 'needs_reply');
    setOwner(passport.owner ?? '');
    setNextStep(passport.next_step ?? '');
    setGist(passport.gist ?? '');
    setTagsText(toList(passport.tags).join(', '));
    const items = toList(passport.points).length ? toList(passport.points) : toList(passport.pains);
    setPointsText(items.join('\n'));
  }, [
    passport?.thread_id,
    passport?.title,
    passport?.title_locked,
    passport?.status,
    passport?.owner,
    passport?.next_step,
    passport?.gist,
    passport?.enriched_at,
  ]);

  if (!passport) {
    return (
      <section className="passport-panel" data-testid="passport-panel">
        <p className="empty">Выберите тред для просмотра паспорта</p>
      </section>
    );
  }

  const place = passport.is_dm
    ? passport.resolved_display_name ?? 'Личные сообщения'
    : passport.channel_name ?? 'канал';
  const tags = splitInput(tagsText, /,/);
  const points = splitInput(pointsText, /\n/);
  const statusOptions = STATUSES.includes(status) ? STATUSES : [status, ...STATUSES];

  const handleSave = () => {
    onSave({
      title,
      title_locked: locked ? 1 : 0,
      title_source: title !== passport.title ? 'manual' : passport.title_source,
      status,
      owner,
      next_step: nextStep,
      gist,
      tags,
      points,
      pains: points,
    });
  };

  return (
    <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда">
      <div className="passport-row">
        <input
          className="passport-title"
          aria-label="Заголовок треда"
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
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
      </div>
      {locked && (
        <p className="lock-hint" data-testid="title-lock-hint">
          Заголовок защищён (title_locked=1) — LLM его не перезапишет
        </p>
      )}
      <div className="passport-meta">
        <span data-testid="passport-place">{place}</span>
        <span className="muted-text">title_source: {passport.title_source}</span>
        {passport.enriched_at && <span className="muted-text">enriched: {passport.enriched_at}</span>}
      </div>
      <label className="field">
        Статус
        <select aria-label="Статус" value={status} onChange={(e) => setStatus(e.target.value)}>
          {statusOptions.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </label>
      <label className="field">
        Ответственный (owner)
        <input aria-label="Ответственный" value={owner} onChange={(e) => setOwner(e.target.value)} />
      </label>
      <label className="field">
        Следующий шаг (next_step)
        <input aria-label="Следующий шаг" value={nextStep} onChange={(e) => setNextStep(e.target.value)} />
      </label>
      <label className="field">
        Суть (gist)
        <textarea aria-label="Суть треда" rows={3} value={gist} onChange={(e) => setGist(e.target.value)} />
      </label>
      <label className="field">
        Теги (через запятую)
        <input aria-label="Теги" value={tagsText} onChange={(e) => setTagsText(e.target.value)} />
      </label>
      {tags.length > 0 && (
        <div className="tag-list" data-testid="passport-tags">
          {tags.map((tag) => <span className="tag" key={tag}>#{tag}</span>)}
        </div>
      )}
      <label className="field">
        Ключевые пункты (по строке)
        <textarea aria-label="Ключевые пункты" rows={3} value={pointsText} onChange={(e) => setPointsText(e.target.value)} />
      </label>
      <ul className="pains" data-testid="passport-points">
        {points.map((point) => <li key={point}>{point}</li>)}
      </ul>
      <div className="passport-actions">
        <button type="button" onClick={handleSave}>Сохранить</button>
        <button type="button" onClick={onEnrich} disabled={busy}>
          {busy ? 'Обновляю…' : 'Обновить паспорт'}
        </button>
      </div>
    </section>
  );
}
