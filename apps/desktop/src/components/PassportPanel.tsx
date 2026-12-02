import { useEffect, useState } from 'react';
import type { ExtendedPassport } from '../api';
import { displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { formatLlmReason, formatThreadStatusLabel } from '../lib/statusLabels';
import { LockIcon, UnlockIcon } from './icons';
import PassportLinksText from './PassportLinksText';
import {
  clampSummaryWindow, PassportEditFields, PassportOverviewSection, PassportSummaryMeta, PassportTechDetails,
} from './PassportMetaSection';

interface Props {
  passport: ExtendedPassport | null; busy: boolean;
  llmAvailable?: boolean; llmStatusReason?: string | null;
  onSave: (patch: Record<string, unknown>) => void; onEnrich: () => void; onNotice?: (message: string) => void;
}
const toList = (v?: string[] | string | null) =>
  Array.isArray(v) ? v.map((s) => s.trim()).filter(Boolean)
    : typeof v === 'string' ? v.split(/[\n,]/).map((s) => s.trim()).filter(Boolean) : [];
const splitInput = (raw: string, sep: RegExp) => raw.split(sep).map((s) => s.trim()).filter(Boolean);

export default function PassportPanel({ passport, busy, llmAvailable = true, llmStatusReason = null, onSave, onEnrich, onNotice }: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(() => passport?.title ?? '');
  const [locked, setLocked] = useState(() => Boolean(passport?.title_locked));
  const [status, setStatus] = useState(() => passport?.status ?? 'needs_reply');
  const [owner, setOwner] = useState(() => passport?.owner ?? '');
  const [nextStep, setNextStep] = useState(() => passport?.next_step ?? '');
  const [overview, setOverview] = useState(() => passport?.overview ?? '');
  const [gist, setGist] = useState(() => passport?.gist ?? '');
  const [tagsText, setTagsText] = useState(() => toList(passport?.tags).join(', '));
  const [pointsText, setPointsText] = useState(() => (toList(passport?.points).length ? toList(passport?.points) : toList(passport?.pains)).join('\n'));
  const [copied, setCopied] = useState(false);

  const reset = (p: ExtendedPassport) => {
    setTitle(p.title ?? ''); setLocked(Boolean(p.title_locked)); setStatus(p.status ?? 'needs_reply');
    setOwner(p.owner ?? ''); setNextStep(p.next_step ?? ''); setOverview(p.overview ?? ''); setGist(p.gist ?? '');
    setTagsText(toList(p.tags).join(', '));
    const items = toList(p.points).length ? toList(p.points) : toList(p.pains);
    setPointsText(items.join('\n'));
  };

  useEffect(() => {
    if (!passport) return;
    setEditing(false); setCopied(false); reset(passport);
  }, [passport?.thread_id, passport?.title, passport?.title_locked, passport?.status, passport?.owner, passport?.next_step, passport?.overview, passport?.gist, passport?.enriched_at]);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(t);
  }, [copied]);

  if (!passport) {
    return <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда"><p className="empty">Выберите тред для просмотра паспорта</p></section>;
  }

  const place = displayChannelLabel(passport);
  const viewTitle = displayThreadTitle({ passport_title: title, is_dm: passport.is_dm });
  const statusMeta = formatThreadStatusLabel(status);
  const tags = splitInput(tagsText, /,/);
  const points = splitInput(pointsText, /\n/);
  const sourceBadge = Number(passport.enriched_at) > 0 ? 'LLM-саммари' : 'Авто-паспорт';
  const summaryWindow = clampSummaryWindow(passport.summary_window_posts ?? passport.summary_posts_limit);
  const enrichHint = !llmAvailable ? formatLlmReason(llmStatusReason, 'LLM недоступен — обновление паспорта отключено') : undefined;

  const handleSave = () => {
    onSave({ title, title_locked: locked ? 1 : 0, title_source: title !== passport.title ? 'manual' : passport.title_source, status, owner, next_step: nextStep, overview, gist, tags, points, pains: points });
    setEditing(false);
  };
  const handleCopyId = async () => {
    try { await navigator.clipboard?.writeText(passport.thread_id); } catch { /* ignore */ }
    setCopied(true);
  };

  return (
    <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда">
      <div className="passport-row">
        {editing ? <input className="passport-title" aria-label="Заголовок треда" value={title} onChange={(e) => { setTitle(e.target.value); setLocked(true); }} />
          : <strong className="passport-title"><PassportLinksText text={viewTitle} onNotice={onNotice} /></strong>}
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
      <div className="passport-actions">
        {editing ? (
          <><button type="button" onClick={handleSave}>Сохранить</button><button type="button" onClick={() => { reset(passport); setEditing(false); }}>Отмена</button></>
        ) : <button type="button" data-testid="passport-edit-btn" onClick={() => setEditing(true)}>Править вручную</button>}
        <button type="button" onClick={onEnrich} disabled={busy || !llmAvailable} title={enrichHint}>{busy ? 'Обновляю…' : 'Обновить паспорт'}</button>
      </div>
      {enrichHint && <p className="muted-text" data-testid="passport-llm-hint">{enrichHint}</p>}
      {!editing ? (
        <div className="passport-card" data-testid="passport-summary-view">
          <PassportOverviewSection overview={overview} gist={gist} summaryWindow={summaryWindow} onNotice={onNotice} />
          {points.length > 0 && (
            <div className="passport-block">
              <h4 className="caption">Ключевые пункты</h4>
              <ul className="pains" data-testid="passport-points">
                {points.map((pt, idx) => <li key={`${idx}-${pt}`}><PassportLinksText text={pt} onNotice={onNotice} /></li>)}
              </ul>
            </div>
          )}
          {tags.length > 0 && <div className="tag-list" data-testid="passport-tags">{tags.map((tag, idx) => <span className="tag" key={`${idx}-${tag}`}>#{tag}</span>)}</div>}
          <PassportSummaryMeta passport={passport} nextStep={nextStep} owner={owner} onNotice={onNotice} />
        </div>
      ) : (
        <PassportEditFields status={status} owner={owner} nextStep={nextStep} overview={overview} gist={gist} tagsText={tagsText} pointsText={pointsText}
          summaryWindow={summaryWindow} setStatus={setStatus} setOwner={setOwner} setNextStep={setNextStep} setOverview={setOverview} setGist={setGist}
          setTagsText={setTagsText} setPointsText={setPointsText} />
      )}
      <PassportTechDetails passport={passport} copied={copied} onCopyId={handleCopyId} />
    </section>
  );
}
