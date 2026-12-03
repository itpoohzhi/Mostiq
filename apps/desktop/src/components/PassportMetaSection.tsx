import type { ExtendedPassport, MentionInteraction } from '../api';
import { formatThreadStatusLabel } from '../lib/statusLabels';
import { AuthorChip } from './feed/AuthorChip';
import { CopyIcon } from './icons';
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

interface EditFieldsProps {
  status: string; owner: string; nextStep: string; overview: string; gist: string; tagsText: string; pointsText: string;
  summaryWindow: number;
  setStatus: (v: string) => void; setOwner: (v: string) => void; setNextStep: (v: string) => void;
  setOverview: (v: string) => void; setGist: (v: string) => void; setTagsText: (v: string) => void; setPointsText: (v: string) => void;
}

export function PassportEditFields(props: EditFieldsProps) {
  const { status, owner, nextStep, overview, gist, tagsText, pointsText, summaryWindow } = props;
  const statusOptions = STATUSES.includes(status) ? STATUSES : [status, ...STATUSES];
  return (
    <>
      <label className="field">Статус<select aria-label="Статус" value={status} onChange={(e) => props.setStatus(e.target.value)}>{statusOptions.map((item) => <option key={item} value={item}>{STATUS_LABELS[item] ?? formatThreadStatusLabel(item).label}</option>)}</select></label>
      <label className="field">Ответственный<input aria-label="Ответственный" value={owner} onChange={(e) => props.setOwner(e.target.value)} /></label>
      <label className="field">Следующий шаг<input aria-label="Следующий шаг" value={nextStep} onChange={(e) => props.setNextStep(e.target.value)} /></label>
      <label className="field">Общее описание<textarea aria-label="Общее описание" rows={3} value={overview} onChange={(e) => props.setOverview(e.target.value)} /></label>
      <label className="field">{`Суть (последние ${summaryWindow} сообщений)`}<textarea aria-label="Суть треда" rows={3} value={gist} onChange={(e) => props.setGist(e.target.value)} /></label>
      <label className="field">Теги<input aria-label="Теги" value={tagsText} onChange={(e) => props.setTagsText(e.target.value)} /></label>
      <label className="field">Ключевые пункты<textarea aria-label="Ключевые пункты" rows={3} value={pointsText} onChange={(e) => props.setPointsText(e.target.value)} /></label>
    </>
  );
}

export function PassportOverviewSection({
  overview, gist, summaryWindow, onNotice, mentionContext,
}: { overview: string; gist: string; summaryWindow: number; onNotice?: (message: string) => void; mentionContext?: MentionInteraction }) {
  return (
    <>
      <div className="passport-block" data-testid="passport-overview">
        <h4 className="caption">Общее описание</h4>
        <p>{overview ? <PassportLinksText text={overview} onNotice={onNotice} mentionContext={mentionContext} /> : 'Общее описание формируется по началу треда'}</p>
      </div>
      <div className="passport-block" data-testid="passport-gist">
        <h4 className="caption">{`Суть (последние ${summaryWindow} сообщений)`}</h4>
        <p>{gist ? <PassportLinksText text={gist} onNotice={onNotice} mentionContext={mentionContext} /> : 'Автоматически формируется по сообщениям треда'}</p>
      </div>
    </>
  );
}

export function PassportSummaryMeta({
  passport, nextStep, owner, onNotice, mentionContext,
}: { passport: ExtendedPassport; nextStep: string; owner: string; onNotice?: (message: string) => void; mentionContext?: MentionInteraction }) {
  const participantsList = passport.participants?.filter(Boolean) ?? [];
  return (
    <>
      <div className="passport-block">
        <h4 className="caption">Следующий шаг</h4>
        <p>{nextStep ? <PassportLinksText text={nextStep} onNotice={onNotice} mentionContext={mentionContext} /> : '—'}</p>
      </div>
      {Boolean(owner || participantsList.length > 0) && (
        <div className="passport-block">
          <h4 className="caption">Ответственный и участники</h4>
          <p>
            {owner && <>Ответственный: <AuthorChip label={owner} className="msg-inline-link" mentionContext={mentionContext} onNotice={onNotice} /></>}
            {owner && participantsList.length > 0 && ' · '}
            {participantsList.length > 0 && (
              <>
                Участники:{' '}
                {participantsList.map((name, i) => (
                  <span key={`${i}-${name}`}>
                    {i > 0 && ', '}
                    <AuthorChip label={name} className="msg-inline-link" mentionContext={mentionContext} onNotice={onNotice} />
                  </span>
                ))}
              </>
            )}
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
