import { memo, useMemo, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import { type SidebarMode, type ThreadSummary } from '../../api';
import { displayThreadTitle, formatPlaceBadge, isRawTechnicalId } from '../../lib/displayLabel';
import { formatThreadStatusLabel, type ThreadStatusTone } from '../../lib/statusLabels';
import { AlertTriangleIcon, BellOffIcon, CheckIcon, MessageSquareIcon, PinIcon } from '../icons';
import { DotMenu } from '../menu/DotMenu';
import { buildThreadMenuItems } from '../menu/threadMenuItems';
import type { UndoNoticeFn } from '../menu/menuActions';
import { RowNotifyToggles } from './RowNotifyToggles';
import { useRowNotify } from './useRowNotify';

type PillIcon = 'bell-off' | 'message' | 'alert' | 'pin' | 'check';
interface ReplyPill { cls: string; tone: ThreadStatusTone; icon: PillIcon; text: string; title?: string }
const NEEDS_REPLY_CODE_MAP: Record<string, { icon: PillIcon; text: string }> = {
  direct: { icon: 'message', text: 'ЛС' },
  mention: { icon: 'alert', text: 'Пинг @вы' },
  reply_to_me: { icon: 'message', text: 'Ответ вам' },
  manual: { icon: 'pin', text: 'Вручную' },
};
export const SIDEBAR_ROW_SPEC: Record<SidebarMode, { height: number; previewLines: 0 | 1 | 2 }> = {
  compact: { height: 44, previewLines: 0 },
  normal: { height: 64, previewLines: 1 },
  wide: { height: 88, previewLines: 2 },
};
const PREVIEW_STYLE: Record<1 | 2, CSSProperties> = {
  1: { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  2: { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', whiteSpace: 'normal', lineHeight: 1.35 },
};

const sidebarListeners = new Set<() => void>();
let sidebarObserver: MutationObserver | null = null;

function readDocSidebarMode(): SidebarMode {
  const raw = typeof document !== 'undefined' ? document.documentElement?.dataset?.sidebar : '';
  return raw === 'compact' || raw === 'normal' || raw === 'wide' ? raw : 'normal';
}

function subscribeSidebarMode(cb: () => void): () => void {
  sidebarListeners.add(cb);
  if (!sidebarObserver && typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {
    sidebarObserver = new MutationObserver(() => { sidebarListeners.forEach((fn) => fn()); });
    sidebarObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sidebar'] });
  }
  return () => {
    sidebarListeners.delete(cb);
    if (sidebarListeners.size === 0 && sidebarObserver) { sidebarObserver.disconnect(); sidebarObserver = null; }
  };
}

function formatReplyPill(thread: ThreadSummary): ReplyPill | null {
  if (thread.triage_status === 'no_reply_needed' || thread.status === 'no_reply_needed' || thread.status === 'not_needed') {
    const meta = formatThreadStatusLabel('no_reply_needed');
    return { cls: 'reply-pill skip', tone: meta.tone, icon: 'bell-off', text: meta.label };
  }
  if (thread.needs_reply_reason && thread.needs_reply !== false) {
    const meta = formatThreadStatusLabel('needs_reply');
    const mapped = thread.needs_reply_code ? NEEDS_REPLY_CODE_MAP[thread.needs_reply_code] : undefined;
    return { cls: 'reply-pill wait', tone: meta.tone, icon: mapped?.icon ?? 'alert', text: mapped?.text ?? meta.label, title: thread.needs_reply_reason };
  }
  if (thread.triage_status === 'answered' || thread.status === 'answered' || thread.status === 'replied') {
    const meta = formatThreadStatusLabel('answered');
    return { cls: 'reply-pill mine', tone: meta.tone, icon: 'check', text: meta.label };
  }
  if (thread.last_is_me) return { cls: 'reply-pill mine', tone: formatThreadStatusLabel('replied').tone, icon: 'check', text: 'Вы ответили' };
  if (thread.needs_reply !== false && (thread.status === 'needs_reply' || thread.status === 'waiting')) {
    const meta = formatThreadStatusLabel(thread.status);
    return { cls: 'reply-pill wait', tone: meta.tone, icon: 'alert', text: meta.label };
  }
  return null;
}

function PillIconView({ icon }: { icon: PillIcon }) {
  if (icon === 'bell-off') return <BellOffIcon size={11} aria-hidden />;
  if (icon === 'message') return <MessageSquareIcon size={11} aria-hidden />;
  if (icon === 'pin') return <PinIcon size={11} aria-hidden />;
  if (icon === 'check') return <CheckIcon size={11} aria-hidden />;
  return <AlertTriangleIcon size={11} aria-hidden />;
}

function formatTimestamp(value?: number | null): { dateTime: string; label: string } | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value < 1e12 ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return null;
  return { dateTime: date.toISOString(), label: date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) };
}

export interface ThreadRowProps {
  thread: ThreadSummary; selected: boolean; onSelect: (id: string) => void;
  rightActionSlot?: ReactNode; sidebarMode?: SidebarMode;
  mmUrl?: string; channelId?: string; userId?: string; channelNotifyEnabled?: boolean;
  onReload?: () => void; onNotice?: (message: string) => void; onUndoNotice?: UndoNoticeFn;
  onShowTechDetails?: (thread: ThreadSummary) => void;
}

export const ThreadRowItem = memo(function ThreadRowItem(props: ThreadRowProps) {
  const { thread, selected, onSelect, rightActionSlot, sidebarMode, mmUrl, channelId, userId, channelNotifyEnabled, onReload, onNotice, onUndoNotice, onShowTechDetails } = props;
  const docMode = useSyncExternalStore<SidebarMode>(subscribeSidebarMode, readDocSidebarMode, () => 'normal');
  const mode: SidebarMode = sidebarMode ?? docMode;
  const spec = SIDEBAR_ROW_SPEC[mode];
  const pill = formatReplyPill(thread);
  const title = displayThreadTitle({ title: isRawTechnicalId(thread.title) ? thread.resolved_display_name : thread.title, preview: thread.preview, is_dm: thread.is_dm });
  const timestamp = formatTimestamp(thread.last_post_at ?? thread.last_ts);
  const cleanPreview = thread.preview && !isRawTechnicalId(thread.preview) ? thread.preview : '';
  const unread = thread.unread ?? thread.unread_count ?? 0;
  const hasRowOverride = !sidebarMode && typeof document !== 'undefined' && Boolean(document.documentElement?.style?.getPropertyValue('--sidebar-row-h'));
  const menuItems = useMemo(() => buildThreadMenuItems({
    threadId: thread.id, mmUrl, postId: thread.id, channelId, userId, pinned: thread.pinned,
    status: thread.triage_status ?? thread.status, channelNotifyEnabled, quoteAuthor: title,
    quoteText: cleanPreview || undefined, onReload, onNotice, onUndoNotice,
    onShowTechDetails: onShowTechDetails ? () => onShowTechDetails(thread) : undefined,
  }), [thread, mmUrl, channelId, userId, channelNotifyEnabled, title, cleanPreview, onReload, onNotice, onUndoNotice, onShowTechDetails]);

  const rowNotify = useRowNotify({
    scope: 'thread', id: thread.id,
    initialNotify: (thread.notify_enabled ?? thread.channel_notify_enabled) !== 0 && !thread.muted,
    initialSound: (thread.sound_enabled ?? thread.channel_sound_enabled) === 1,
    onReload, onNotice,
  });
  const showPill = Boolean(pill && !(thread.is_dm && pill.icon === 'message' && pill.text === 'ЛС'));
  const placeLabel = formatPlaceBadge({ ...thread, kind: thread.channel_type });
  return (
    <div className={`rail-row rail-row-grid thread-item rail-row--${mode}${selected ? ' thread-item-active' : ''}`} data-row-key={thread.id} data-sidebar-mode={mode} data-has-focus={thread.focus_post_id ? 'true' : undefined} style={{ minHeight: hasRowOverride ? 'var(--sidebar-row-h)' : `${spec.height}px` }}>
      <button type="button" className="rail-row__open" aria-current={selected} onClick={() => onSelect(thread.id)}>
        <span className="thread-title">{title}</span>
        {spec.previewLines > 0 && cleanPreview ? <span className="thread-preview" data-preview-lines={spec.previewLines} style={spec.previewLines === 2 ? PREVIEW_STYLE[2] : PREVIEW_STYLE[1]}>{thread.last_is_me && !cleanPreview.startsWith('Вы:') ? `Вы: ${cleanPreview}` : cleanPreview}</span> : null}
        <span className="thread-meta-row rail-row__meta-footer">
          <span className="thread-meta">
            <span className="thread-place-chip" data-testid={`thread-row-place-${thread.id}`}>{placeLabel}</span>
            {timestamp && <><span aria-hidden="true"> · </span><time className="tabular-nums" dateTime={timestamp.dateTime} title={timestamp.dateTime}>{timestamp.label}</time></>}
            {unread > 0 ? <span className="badge tabular-nums">{unread}</span> : null}
          </span>
          {showPill && pill && <span className={pill.cls} title={pill.title}><span className={`status-dot status-dot--${pill.tone}`} aria-hidden="true" /><PillIconView icon={pill.icon} /><span>{pill.text}</span></span>}
        </span>
      </button>
      <div className="rail-row__actions">
        <RowNotifyToggles rowKey={thread.id} notifyEnabled={rowNotify.notifyEnabled} soundEnabled={rowNotify.soundEnabled} onToggleNotify={rowNotify.toggleNotify} onToggleSound={rowNotify.toggleSound} />
        {rightActionSlot}
        <DotMenu items={menuItems} label="Действия с тредом" rowKey={thread.id} testId={`thread-dot-menu-${thread.id}`} menuTestId={`thread-dot-menu-surface-${thread.id}`} />
      </div>
    </div>
  );
});
