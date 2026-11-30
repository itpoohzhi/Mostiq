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
  if (typeof value === 'string') return value.split(/[\n,]/).map((item) => item.trim()).filter(Boolean);
  return [];
}

function splitInput(raw: string, separator: RegExp): string[] {
  return raw.split(separator).map((item) => item.trim()).filter(Boolean);
}

export default function PassportPanel({ passport, busy, onSave, onEnrich }: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [locked, setLocked] = useState(false);
  const [status, setStatus] = useState('needs_reply');
  const [owner, setOwner] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [gist, setGist] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [pointsText, setPointsText] = useState('');

  const resetFromPassport = (p: ExtendedPassport) => {
    setTitle(p.title ?? '');
    setLocked(Boolean(p.title_locked));
    setStatus(p.status ?? 'needs_reply');
    setOwner(p.owner ?? '');
    setNextStep(p.next_step ?? '');
    setGist(p.gist ?? '');
    setTagsText(toList(p.tags).join(', '));
    const items = toList(p.points).length ? toList(p.points) : toList(p.pains);
    setPointsText(items.join('\n'));
  };

  useEffect(() => {
    if (!passport) return;
    setEditing(false);
    resetFromPassport(passport);
  }, [passport?.thread_id, passport?.title, passport?.title_locked, passport?.status, passport?.owner, passport?.next_step, passport?.gist, passport?.enriched_at]);

  if (!passport) {
    return (
      <section className="passport-panel" data-testid="passport-panel">
        <p className="empty">Выберите тред для просмотра паспорта</p>
      </section>
    );
  }

  const place = passport.is_dm ? (passport.resolved_display_name ?? 'Личные сообщения') : (passport.channel_name ?? 'канал');
  const tags = splitInput(tagsText, /,/);
  const points = splitInput(pointsText, /\n/);
  const statusOptions = STATUSES.includes(status) ? STATUSES : [status, ...STATUSES];
  const sourceBadge = Number(passport.enriched_at) > 0 ? '✨ LLM-саммари' : '🤖 Авто-паспорт по треду';

  const handleSave = () => {
    onSave({
      title, title_locked: locked ? 1 : 0,
      title_source: title !== passport.title ? 'manual' : passport.title_source,
      status, owner, next_step: nextStep, gist, tags, points, pains: points,
    });
    setEditing(false);
  };

  return (
    <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда">
      <div className="passport-row">
        {editing ? (
          <input className="passport-title" aria-label="Заголовок треда" value={title} onChange={(e) => { setTitle(e.target.value); setLocked(true); }} />
        ) : (
          <strong className="passport-title">{title || 'Тред без названия'}</strong>
        )}
        <button type="button" className="lock" aria-label="Замок заголовка" aria-pressed={locked}
          onClick={() => { const next = !locked; setLocked(next); onSave({ title_locked: next ? 1 : 0 }); }}>
          {locked ? '🔒' : '🔓'}
        </button>
      </div>
      {locked && <p className="lock-hint" data-testid="title-lock-hint">Заголовок защищён (title_locked=1) — LLM его не перезапишет</p>}
      <div className="passport-meta">
        <span data-testid="passport-place">{place}</span>
        <span className="muted-text">{sourceBadge}</span>
        <span className="status">{status}</span>
      </div>
      {!editing ? (
        <div className="passport-card" data-testid="passport-summary-view">
          <div className="passport-block"><h4>Суть</h4><p>{gist || 'Автоматически формируется по сообщениям треда'}</p></div>
          {points.length > 0 && (
            <div className="passport-block">
              <h4>Ключевые пункты</h4>
              <ul className="pains" data-testid="passport-points">{points.map((pt, idx) => <li key={`${idx}-${pt}`}>{pt}</li>)}</ul>
            </div>
          )}
          {tags.length > 0 && (
            <div className="tag-list" data-testid="passport-tags">{tags.map((tag, idx) => <span className="tag" key={`${idx}-${tag}`}>#{tag}</span>)}</div>
          )}
          <div className="passport-block"><h4>Следующий шаг</h4><p>{nextStep || '—'}</p></div>
          {Boolean(owner || passport.participants?.length) && (
            <div className="passport-block">
              <h4>Ответственный и участники</h4>
              <p>{[owner ? `Ответственный: ${owner}` : '', passport.participants?.length ? `Участники: ${passport.participants.join(', ')}` : ''].filter(Boolean).join(' · ')}</p>
            </div>
          )}
        </div>
      ) : (
        <>
          <label className="field">Статус<select aria-label="Статус" value={status} onChange={(e) => setStatus(e.target.value)}>{statusOptions.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
          <label className="field">Ответственный<input aria-label="Ответственный" value={owner} onChange={(e) => setOwner(e.target.value)} /></label>
          <label className="field">Следующий шаг<input aria-label="Следующий шаг" value={nextStep} onChange={(e) => setNextStep(e.target.value)} /></label>
          <label className="field">Суть<textarea aria-label="Суть треда" rows={3} value={gist} onChange={(e) => setGist(e.target.value)} /></label>
          <label className="field">Теги<input aria-label="Теги" value={tagsText} onChange={(e) => setTagsText(e.target.value)} /></label>
          <label className="field">Ключевые пункты<textarea aria-label="Ключевые пункты" rows={3} value={pointsText} onChange={(e) => setPointsText(e.target.value)} /></label>
        </>
      )}
      <div className="passport-actions">
        {editing ? (
          <>
            <button type="button" onClick={handleSave}>Сохранить</button>
            <button type="button" onClick={() => { resetFromPassport(passport); setEditing(false); }}>Отмена</button>
          </>
        ) : (
          <button type="button" data-testid="passport-edit-btn" onClick={() => setEditing(true)}>Править вручную</button>
        )}
        <button type="button" onClick={onEnrich} disabled={busy}>{busy ? 'Обновляю…' : 'Обновить паспорт'}</button>
      </div>
    </section>
  );
}
