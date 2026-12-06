import { useEffect, useState } from 'react';
import type { ExtendedPassport, MentionInteraction } from '../api';
import { formatLlmReason } from '../lib/statusLabels';
import { DotMenu } from './menu/DotMenu';
import { clampSummaryWindow, PassportEditForm, PassportEssenceRows } from './PassportMetaSection';

interface Props {
  passport: ExtendedPassport | null; busy: boolean;
  llmAvailable?: boolean; llmStatusReason?: string | null;
  mentionContext?: MentionInteraction;
  onSave: (patch: Record<string, unknown>) => void; onEnrich: () => void; onNotice?: (message: string) => void;
  /** Свернуть/развернуть карточку сути (в объединённой правой панели освобождает место чату). */
  collapsed?: boolean; onToggleCollapsed?: () => void;
}

/** UX-v20: компактная «Суть треда» над чатом — без заголовка, места, тегов и списка участников. */
export default function PassportPanel({
  passport, busy, llmAvailable = true, llmStatusReason = null, mentionContext, onSave, onEnrich, onNotice, collapsed = false, onToggleCollapsed,
}: Props) {
  const [editing, setEditing] = useState(false);
  useEffect(() => { setEditing(false); }, [passport?.thread_id, passport?.title, passport?.title_locked, passport?.status, passport?.owner, passport?.next_step, passport?.overview, passport?.gist, passport?.enriched_at]);

  if (!passport) {
    return <section className="passport-panel" data-testid="passport-panel" aria-label="Паспорт треда"><p className="empty">Выберите тред для просмотра паспорта</p></section>;
  }

  const sourceBadge = Number(passport.enriched_at) > 0 ? 'LLM' : 'Авто';
  const enrichHint = !llmAvailable ? formatLlmReason(llmStatusReason, 'LLM недоступен — обновление паспорта отключено') : undefined;
  const summaryWindow = clampSummaryWindow(passport.summary_window_posts ?? passport.summary_posts_limit);
  const handleSave = (patch: Record<string, unknown>) => { onSave(patch); setEditing(false); };

  return (
    <section className="passport-panel passport-essence" data-testid="passport-panel" aria-label="Паспорт треда" data-collapsed={collapsed || undefined}>
      <div className="passport-head">
        {onToggleCollapsed && (
          <button type="button" className="passport-collapse" data-testid="passport-collapse-toggle" aria-expanded={!collapsed}
            aria-label={collapsed ? 'Развернуть суть треда' : 'Свернуть суть треда'} onClick={onToggleCollapsed}>
            <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
          </button>
        )}
        <strong className="passport-head__title">Суть треда</strong>
        <span className="passport-source-chip" data-testid="passport-source" title={sourceBadge === 'LLM' ? 'Сводка обновлена LLM' : 'Автоматическая сводка без LLM'}>{sourceBadge}</span>
        <DotMenu label="Действия с паспортом" testId="passport-menu" menuTestId="passport-menu-surface" className="passport-head__menu" items={[
          ...(!editing ? [{ id: 'passport-edit', label: 'Править суть', onSelect: () => { if (collapsed) onToggleCollapsed?.(); setEditing(true); } }] : []),
          { id: 'passport-enrich', label: busy ? 'Обновляю…' : 'Обновить через LLM', disabled: busy || !llmAvailable, reason: enrichHint || undefined, onSelect: onEnrich },
        ]} />
      </div>
      {!collapsed && (editing
        ? <PassportEditForm passport={passport} summaryWindow={summaryWindow} onSave={handleSave} onCancel={() => setEditing(false)} />
        : <PassportEssenceRows overview={passport.overview ?? ''} gist={passport.gist ?? ''} nextStep={passport.next_step ?? ''} onNotice={onNotice} mentionContext={mentionContext} />)}
    </section>
  );
}
