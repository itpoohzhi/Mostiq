import { LlmTokenButton } from './settings/LlmTokenModal';
import { useEffect, useState } from 'react';
import type { ExtendedPassport, MentionInteraction } from '../api';
import { displayThreadTitle, formatPlaceBadge } from '../lib/displayLabel';
import { formatLlmReason, formatThreadStatusLabel } from '../lib/statusLabels';
import { LockIcon, UnlockIcon } from './icons';
import { DotMenu } from './menu/DotMenu';
import PassportLinksText from './PassportLinksText';
import { clampSummaryWindow, PassportEditFields, PassportOverviewSection, PassportSummaryMeta } from './PassportMetaSection';

interface Props {
  passport: ExtendedPassport | null; busy: boolean;
  llmAvailable?: boolean; llmStatusReason?: string | null;
  mentionContext?: MentionInteraction;
  onSave: (patch: Record<string, unknown>) => void; onEnrich: () => void; onNotice?: (message: string) => void;
  onTagClick?: (tag: string) => void;
}
const toList = (v?: string[] | string | null) =>
  Array.isArray(v) ? v.map((s) => s.trim()).filter(Boolean)
    : typeof v === 'string' ? v.split(/[\n,]/).map((s) => s.trim()).filter(Boolean) : [];
const splitInput = (raw: string, sep: RegExp) => raw.split(sep).map((s) => s.trim()).filter(Boolean);

export default function PassportPanel({ passport, busy, llmAvailable = true, llmStatusReason = null, mentionContext, onSave, onEnrich, onNotice, onTagClick }: Props) {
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

  const reset = (p: ExtendedPassport) => {
    setTitle(p.title ?? ''); setLocked(Boolean(p.title_locked)); setStatus(p.status ?? 'needs_reply');
    setOwner(p.owner ?? ''); setNextStep(p.next_step ?? ''); setOverview(p.overview ?? ''); setGist(p.gist ?? '');
    setTagsText(toList(p.tags).join(', '));
    const items = toList(p.points).length ? toList(p.points) : toList(p.pains);
    setPointsText(items.join('\n'));
  };

  useEffect(() => {
    if (!passport) return;
    setEditing(false); reset(passport);
  }, [passport?.thread_id, passport?.title, passport?.title_locked, passport?.status, passport?.owner, passport?.next_step, passport?.overview, passport?.gist, passport?.enriched_at]);

  if (!passport) {
    return <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда"><p className="empty">Выберите тред для просмотра паспорта</p></section>;
  }

  const place = formatPlaceBadge(passport);
  const viewTitle = displayThreadTitle({ passport_title: title, is_dm: passport.is_dm, peer_name: (passport as ExtendedPassport & { peer_name?: string | null }).peer_name ?? null });
  const canJumpPlace = Boolean(passport.channel_id && mentionContext?.onOpenChannel);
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

  return (
    <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда">
      <div className="passport-row">
        {editing ? <input className="passport-title" aria-label="Заголовок треда" value={title} onChange={(e) => { setTitle(e.target.value); setLocked(true); }} />
          : <strong className="passport-title"><PassportLinksText text={viewTitle} interactive={false} onNotice={onNotice} mentionContext={mentionContext} /></strong>}
        <button type="button" className="lock" aria-label="Замок заголовка" aria-pressed={locked}
          onClick={() => { const next = !locked; setLocked(next); onSave({ title_locked: next ? 1 : 0 }); }}>
          {locked ? <LockIcon size={15} /> : <UnlockIcon size={15} />}
        </button>
        <DotMenu label="Действия с паспортом" testId="passport-menu" menuTestId="passport-menu-surface" items={[
          ...(!editing ? [{ id: 'passport-edit', label: 'Править вручную', onSelect: () => setEditing(true) }] : []),
          { id: 'passport-enrich', label: busy ? 'Обновляю…' : 'Обновить паспорт', disabled: busy || !llmAvailable, reason: enrichHint || undefined, onSelect: onEnrich },
        ]} />
      </div>
      {locked && <p className="lock-hint" data-testid="title-lock-hint">Заголовок защищён — фоновый LLM его не перезапишет</p>}
      <div className="passport-meta">
        {canJumpPlace ? (
          <button type="button" className="thread-header-place-btn" data-testid="passport-place" onClick={() => { if (passport.channel_id) mentionContext?.onOpenChannel?.(passport.channel_id); }}>{place}</button>
        ) : <span data-testid="passport-place">{place}</span>}
        <span className="muted-text">{sourceBadge}</span>
        <span className={`status-pill status-pill--${statusMeta.tone}`}>{statusMeta.label}</span>
      </div>
      {editing && (
        <div className="passport-actions">
          <button type="button" onClick={handleSave}>Сохранить</button>
          <button type="button" onClick={() => { reset(passport); setEditing(false); }}>Отмена</button>
        </div>
      )}
      <LlmTokenButton available={llmAvailable} reason={llmStatusReason} />
      {enrichHint && <p className="muted-text" data-testid="passport-llm-hint">{enrichHint}</p>}
      {!editing ? (
        <div className="passport-card" data-testid="passport-summary-view">
          <PassportOverviewSection overview={overview} gist={gist} summaryWindow={summaryWindow} onNotice={onNotice} mentionContext={mentionContext} />
          {points.length > 0 && (
            <div className="passport-block">
              <h4 className="caption">Ключевые пункты</h4>
              <ul className="pains" data-testid="passport-points">
                {points.map((pt, idx) => <li key={`${idx}-${pt}`}><PassportLinksText text={pt} onNotice={onNotice} mentionContext={mentionContext} /></li>)}
              </ul>
            </div>
          )}
          {tags.length > 0 && (
            <div className="tag-list" data-testid="passport-tags">
              {tags.map((tag, idx) => (onTagClick ? (
                <button type="button" className="tag tag--clickable" data-testid={`passport-tag-${idx}`} key={`${idx}-${tag}`} onClick={() => onTagClick(tag)}>#{tag}</button>
              ) : <span className="tag" key={`${idx}-${tag}`}>#{tag}</span>))}
            </div>
          )}
          <PassportSummaryMeta passport={passport} nextStep={nextStep} owner={owner} onNotice={onNotice} mentionContext={mentionContext} />
        </div>
      ) : (
        <PassportEditFields status={status} owner={owner} nextStep={nextStep} overview={overview} gist={gist} tagsText={tagsText} pointsText={pointsText}
          summaryWindow={summaryWindow} setStatus={setStatus} setOwner={setOwner} setNextStep={setNextStep} setOverview={setOverview} setGist={setGist}
          setTagsText={setTagsText} setPointsText={setPointsText} />
      )}
    </section>
  );
}
