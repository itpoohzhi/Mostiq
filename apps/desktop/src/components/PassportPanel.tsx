import { useEffect, useState } from 'react';
import { displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { formatThreadStatusLabel } from '../lib/statusLabels';
import { CopyIcon, LockIcon, UnlockIcon } from './icons';
import type { ExtendedPassport } from './StickyPassport';

interface Props {
  passport: ExtendedPassport | null;
  busy: boolean;
  onSave: (patch: Record<string, unknown>) => void;
  onEnrich: () => void;
}

const STATUSES = ['needs_reply', 'active', 'waiting', 'done', 'snoozed', 'open'];
const STATUS_OPTION_LABELS: Readonly<Record<string, string>> = {
  needs_reply: 'Требует ответа',
  active: 'Активный',
  waiting: 'Ждёт ответа',
  done: 'Готово',
  snoozed: 'Отложен',
  open: 'Открыт',
};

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
  const [copied, setCopied] = useState(false);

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
    setCopied(false);
    resetFromPassport(passport);
  }, [passport?.thread_id, passport?.title, passport?.title_locked, passport?.status, passport?.owner, passport?.next_step, passport?.gist, passport?.enriched_at]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  if (!passport) {
    return (
      <section className="passport-panel" data-testid="passport-panel">
        <p className="empty">Выберите тред для просмотра паспорта</p>
      </section>
    );
  }

  const place = displayChannelLabel(passport);
  const viewTitle = displayThreadTitle({ passport_title: title, is_dm: passport.is_dm });
  const statusMeta = formatThreadStatusLabel(status);
  const tags = splitInput(tagsText, /,/);
  const points = splitInput(pointsText, /\n/);
  const statusOptions = STATUSES.includes(status) ? STATUSES : [status, ...STATUSES];
  const sourceBadge = Number(passport.enriched_at) > 0 ? 'LLM-саммари' : 'Авто-паспорт';

  const handleSave = () => {
    onSave({
      title, title_locked: locked ? 1 : 0,
      title_source: title !== passport.title ? 'manual' : passport.title_source,
      status, owner, next_step: nextStep, gist, tags, points, pains: points,
    });
    setEditing(false);
  };

  const handleCopyId = async () => {
    try { await navigator.clipboard?.writeText(passport.thread_id); } catch { /* Clipboard unavailable */ }
    setCopied(true);
  };

  return (
    <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда">
      <div className="passport-row">
        {editing ? (
          <input className="passport-title" aria-label="Заголовок треда" value={title} onChange={(e) => { setTitle(e.target.value); setLocked(true); }} />
        ) : (
          <strong className="passport-title">{viewTitle}</strong>
        )}
        <button type="button" className="lock" aria-label="Замок заголовка" aria-pressed={locked}
          onClick={() => { const next = !locked; setLocked(next); onSave({ title_locked: next ? 1 : 0 }); }}>
          {locked ? <LockIcon size={15} /> : <UnlockIcon size={15} />}
        </button>
      </div>
      {locked && <p className="lock-hint" data-testid="title-lock-hint">Заголовок защищён — фоновый LLM его не перезапишет</p>}
      <div className="passport-meta">
        <span data-testid="passport-place">{place}</span>
        <span className="muted-text">{sourceBadge}</span>
        <span className={`status-pill status-pill--${statusMeta.tone}`}>{statusMeta.label}</span>
      </div>
      {!editing ? (
        <div className="passport-card" data-testid="passport-summary-view">
          <div className="passport-block"><h4 className="caption">Суть</h4><p>{gist || 'Автоматически формируется по сообщениям треда'}</p></div>
          {points.length > 0 && (
            <div className="passport-block">
              <h4 className="caption">Ключевые пункты</h4>
              <ul className="pains" data-testid="passport-points">{points.map((pt, idx) => <li key={`${idx}-${pt}`}>{pt}</li>)}</ul>
            </div>
          )}
          {tags.length > 0 && (
            <div className="tag-list" data-testid="passport-tags">{tags.map((tag, idx) => <span className="tag" key={`${idx}-${tag}`}>#{tag}</span>)}</div>
          )}
          <div className="passport-block"><h4 className="caption">Следующий шаг</h4><p>{nextStep || '—'}</p></div>
          {Boolean(owner || passport.participants?.length) && (
            <div className="passport-block">
              <h4 className="caption">Ответственный и участники</h4>
              <p>{[owner ? `Ответственный: ${owner}` : '', passport.participants?.length ? `Участники: ${passport.participants.join(', ')}` : ''].filter(Boolean).join(' · ')}</p>
            </div>
          )}
        </div>
      ) : (
        <>
          <label className="field">Статус<select aria-label="Статус" value={status} onChange={(e) => setStatus(e.target.value)}>{statusOptions.map((item) => <option key={item} value={item}>{STATUS_OPTION_LABELS[item] ?? formatThreadStatusLabel(item).label}</option>)}</select></label>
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
      <details className="tech-details">
        <summary>Технические сведения</summary>
        <div className="tech-details-body">
          <span>thread_id: <code className="mono" style={{ fontFamily: 'var(--font-mono)' }}>{passport.thread_id}</code></span>
          <span>channel_id: <code className="mono" style={{ fontFamily: 'var(--font-mono)' }}>{passport.channel_id || '—'}</code></span>
          <span>title_source: <code className="mono" style={{ fontFamily: 'var(--font-mono)' }}>{passport.title_source}</code></span>
          <span>status: <code className="mono" style={{ fontFamily: 'var(--font-mono)' }}>{passport.status}</code></span>
          <button type="button" className="btn-secondary" onClick={handleCopyId}>
            <CopyIcon size={12} /><span>{copied ? 'ID скопирован' : 'Копировать ID'}</span>
          </button>
        </div>
      </details>
    </section>
  );
}
