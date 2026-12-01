import type { ExtendedPassport } from '../api';
import { formatThreadStatusLabel } from '../lib/statusLabels';
import { CopyIcon } from './icons';
import PassportLinksText from './PassportLinksText';

const STATUSES = ['needs_reply', 'active', 'waiting', 'done', 'snoozed', 'open'];
const STATUS_LABELS: Readonly<Record<string, string>> = {
  needs_reply: 'Требует ответа', active: 'Активный', waiting: 'Ждёт ответа', done: 'Готово', snoozed: 'Отложен', open: 'Открыт',
};

interface EditFieldsProps {
  status: string; owner: string; nextStep: string; gist: string; tagsText: string; pointsText: string;
  setStatus: (v: string) => void; setOwner: (v: string) => void; setNextStep: (v: string) => void;
  setGist: (v: string) => void; setTagsText: (v: string) => void; setPointsText: (v: string) => void;
}

export function PassportEditFields({
  status, owner, nextStep, gist, tagsText, pointsText,
  setStatus, setOwner, setNextStep, setGist, setTagsText, setPointsText,
}: EditFieldsProps) {
  const statusOptions = STATUSES.includes(status) ? STATUSES : [status, ...STATUSES];
  return (
    <>
      <label className="field">Статус<select aria-label="Статус" value={status} onChange={(e) => setStatus(e.target.value)}>{statusOptions.map((item) => <option key={item} value={item}>{STATUS_LABELS[item] ?? formatThreadStatusLabel(item).label}</option>)}</select></label>
      <label className="field">Ответственный<input aria-label="Ответственный" value={owner} onChange={(e) => setOwner(e.target.value)} /></label>
      <label className="field">Следующий шаг<input aria-label="Следующий шаг" value={nextStep} onChange={(e) => setNextStep(e.target.value)} /></label>
      <label className="field">Суть<textarea aria-label="Суть треда" rows={3} value={gist} onChange={(e) => setGist(e.target.value)} /></label>
      <label className="field">Теги<input aria-label="Теги" value={tagsText} onChange={(e) => setTagsText(e.target.value)} /></label>
      <label className="field">Ключевые пункты<textarea aria-label="Ключевые пункты" rows={3} value={pointsText} onChange={(e) => setPointsText(e.target.value)} /></label>
    </>
  );
}

export function PassportSummaryMeta({
  passport, nextStep, owner, onNotice,
}: { passport: ExtendedPassport; nextStep: string; owner: string; onNotice?: (message: string) => void }) {
  const participants = passport.participants?.length ? passport.participants.join(', ') : '';
  return (
    <>
      <div className="passport-block">
        <h4 className="caption">Следующий шаг</h4>
        <p>{nextStep ? <PassportLinksText text={nextStep} onNotice={onNotice} /> : '—'}</p>
      </div>
      {Boolean(owner || participants) && (
        <div className="passport-block">
          <h4 className="caption">Ответственный и участники</h4>
          <p>
            {owner && <>Ответственный: <PassportLinksText text={owner} onNotice={onNotice} /></>}
            {owner && participants && ' · '}
            {participants && <>Участники: {participants}</>}
          </p>
        </div>
      )}
    </>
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
