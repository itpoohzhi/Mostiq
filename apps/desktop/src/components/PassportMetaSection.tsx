import { useState } from 'react';
import type { ExtendedPassport, MentionInteraction } from '../api';
import { formatThreadStatusLabel } from '../lib/statusLabels';
import { CopyIcon, LockIcon, UnlockIcon } from './icons';
import PassportLinksText from './PassportLinksText';

const STATUSES = ['needs_reply', 'active', 'waiting', 'done', 'snoozed', 'open'];
const STATUS_LABELS: Readonly<Record<string, string>> = {
  needs_reply: 'Требует ответа', active: 'Активный', waiting: 'Ждёт ответа', done: 'Готово', snoozed: 'Отложен', open: 'Открыт',
};
const SUMMARY_MIN = 20;
const SUMMARY_MAX = 50;

export function clampSummaryWindow(value?: number | null): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return SUMMARY_MIN;
  return Math.min(SUMMARY_MAX, Math.max(SUMMARY_MIN, Math.round(n)));
}

const toList = (v?: string[] | string | null) =>
  Array.isArray(v) ? v.map((s) => s.trim()).filter(Boolean)
    : typeof v === 'string' ? v.split(/[\n,]/).map((s) => s.trim()).filter(Boolean) : [];
const splitInput = (raw: string, sep: RegExp) => raw.split(sep).map((s) => s.trim()).filter(Boolean);

interface EditFormProps {
  passport: ExtendedPassport;
  summaryWindow: number;
  onSave: (patch: Record<string, unknown>) => void;
  onCancel: () => void;
}

/** Ручная правка паспорта: единственное место, где доступны заголовок, замок, статус, владелец, теги и пункты. */
export function PassportEditForm({ passport, summaryWindow, onSave, onCancel }: EditFormProps) {
  const [title, setTitle] = useState(passport.title ?? '');
  const [locked, setLocked] = useState(Boolean(passport.title_locked));
  const [status, setStatus] = useState(passport.status ?? 'needs_reply');
  const [owner, setOwner] = useState(passport.owner ?? '');
  const [nextStep, setNextStep] = useState(passport.next_step ?? '');
  const [overview, setOverview] = useState(passport.overview ?? '');
  const [gist, setGist] = useState(passport.gist ?? '');
  const [tagsText, setTagsText] = useState(toList(passport.tags).join(', '));
  const [pointsText, setPointsText] = useState((toList(passport.points).length ? toList(passport.points) : toList(passport.pains)).join('\n'));
  const statusOptions = STATUSES.includes(status) ? STATUSES : [status, ...STATUSES];

  const save = () => {
    const points = splitInput(pointsText, /\n/);
    onSave({
      title, title_locked: locked ? 1 : 0, title_source: title !== passport.title ? 'manual' : passport.title_source,
      status, owner, next_step: nextStep, overview, gist, tags: splitInput(tagsText, /,/), points, pains: points,
    });
  };

  return (
    <div className="passport-edit" data-testid="passport-edit-form">
      <div className="passport-row">
        <input className="passport-title" aria-label="Заголовок треда" value={title} onChange={(e) => { setTitle(e.target.value); setLocked(true); }} />
        <button type="button" className="lock" aria-label="Замок заголовка" aria-pressed={locked} onClick={() => setLocked((v) => !v)}>
          {locked ? <LockIcon size={15} /> : <UnlockIcon size={15} />}
        </button>
      </div>
      {locked && <p className="lock-hint" data-testid="title-lock-hint">Заголовок защищён — фоновый LLM его не перезапишет</p>}
      <label className="field">Статус<select aria-label="Статус" value={status} onChange={(e) => setStatus(e.target.value)}>{statusOptions.map((item) => <option key={item} value={item}>{STATUS_LABELS[item] ?? formatThreadStatusLabel(item).label}</option>)}</select></label>
      <label className="field">Ответственный<input aria-label="Ответственный" value={owner} onChange={(e) => setOwner(e.target.value)} /></label>
      <label className="field">Следующий шаг<input aria-label="Следующий шаг" value={nextStep} onChange={(e) => setNextStep(e.target.value)} /></label>
      <label className="field">Общее описание<textarea aria-label="Общее описание" rows={3} value={overview} onChange={(e) => setOverview(e.target.value)} /></label>
      <label className="field">{`Суть (последние ${summaryWindow} сообщений)`}<textarea aria-label="Суть треда" rows={3} value={gist} onChange={(e) => setGist(e.target.value)} /></label>
      <label className="field">Теги<input aria-label="Теги" value={tagsText} onChange={(e) => setTagsText(e.target.value)} /></label>
      <label className="field">Ключевые пункты<textarea aria-label="Ключевые пункты" rows={3} value={pointsText} onChange={(e) => setPointsText(e.target.value)} /></label>
      <div className="passport-actions">
        <button type="button" onClick={save}>Сохранить</button>
        <button type="button" onClick={onCancel}>Отмена</button>
      </div>
    </div>
  );
}

interface EssenceProps {
  overview: string; gist: string; nextStep: string;
  onNotice?: (message: string) => void; mentionContext?: MentionInteraction;
}

/** Компактная суть без дублей: «Что происходит» · «В чём проблема» · «Что нужно сделать» (пустые строки скрыты). */
export function PassportEssenceRows({ overview, gist, nextStep, onNotice, mentionContext }: EssenceProps) {
  const norm = (v: string) => v.trim();
  const gistText = norm(gist) && norm(gist) !== norm(overview) ? norm(gist) : '';
  const rows = [
    { id: 'overview', label: 'Что происходит', text: norm(overview), interactive: false },
    { id: 'gist', label: 'В чём проблема', text: gistText, interactive: true },
    { id: 'next-step', label: 'Что нужно сделать', text: norm(nextStep), interactive: true },
  ].filter((row) => row.text);
  if (!rows.length) return <p className="passport-empty muted-text" data-testid="passport-empty">Мало данных для сводки</p>;
  return (
    <div className="passport-essence-rows" data-testid="passport-summary-view">
      {rows.map((row) => (
        <div className="passport-essence-row" key={row.id} data-testid={`passport-${row.id}`}>
          <h4 className="caption">{row.label}</h4>
          <p><PassportLinksText text={row.text} interactive={row.interactive} onNotice={onNotice} mentionContext={mentionContext} /></p>
        </div>
      ))}
    </div>
  );
}

export function PassportTechDetails({ passport, copied, onCopyId }: { passport: ExtendedPassport; copied: boolean; onCopyId: () => void }) {
  return (
    <details className="tech-details">
      <summary>Технические сведения</summary>
      <div className="tech-details-body">
        <span>thread_id: <code className="mono">{passport.thread_id}</code></span>
        <span>channel_id: <code className="mono">{passport.channel_id || '—'}</code></span>
        <span>title_source: <code className="mono">{passport.title_source}</code></span>
        <span>status: <code className="mono">{passport.status}</code></span>
        <button type="button" className="btn-secondary" onClick={onCopyId}>
          <CopyIcon size={12} /><span>{copied ? 'ID скопирован' : 'Копировать ID'}</span>
        </button>
      </div>
    </details>
  );
}
