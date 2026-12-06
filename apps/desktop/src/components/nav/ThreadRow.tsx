import { ThreadAvatar } from '../avatar/ThreadAvatar';
import { isUiPinned } from '../../api/pinTypes';
import { memo, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { type SidebarMode, type ThreadSummary } from '../../api';
import { displayPeerName, displayThreadTitle, isRawTechnicalId, formatPlaceBadge } from '../../lib/displayLabel';
import { formatThreadStatusLabel, type ThreadStatusTone } from '../../lib/statusLabels';
import { resolveUnreadCount } from '../../lib/unreadCount';
import { AlertTriangleIcon, BellOffIcon, CheckIcon, MessageSquareIcon, PinIcon } from '../icons';
import { DotMenu } from '../menu/DotMenu';
import { buildThreadMenuItems } from '../menu/threadMenuItems';
import type { UndoNoticeFn } from '../menu/menuActions';
import { RowMetaFooter } from './RowMetaFooter';
import { RowNotifyToggles } from './RowNotifyToggles';
import { RowTitlePreview } from './RowTitlePreview';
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
  const isDm = Boolean(thread.is_dm || thread.channel_type === 'D');
  const peerName = displayPeerName(thread.peer_name) || displayPeerName(thread.resolved_display_name);
  const title = displayThreadTitle({ ...thread, is_dm: isDm, peer_name: peerName });
  const timestamp = formatTimestamp(thread.last_post_at ?? thread.last_ts);
  const preview = isDm ? thread.preview : thread.first_preview || thread.preview;
  const cleanPreview = preview && !isRawTechnicalId(preview) ? preview : '';
  const unread = resolveUnreadCount(thread);
  const hasRowOverride = !sidebarMode && typeof document !== 'undefined' && Boolean(document.documentElement?.style?.getPropertyValue('--sidebar-row-h'));
  const menuItems = useMemo(() => buildThreadMenuItems({
    threadId: thread.id, mmUrl, postId: thread.id, channelId, userId, pinned: thread.pinned, uiPinned: isUiPinned(thread),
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
  const previewLabel = cleanPreview && isDm && thread.last_is_me && !cleanPreview.startsWith('Вы:') ? `Вы: ${cleanPreview}` : cleanPreview;
  return (
    <div className={`rail-row rail-row-grid thread-item rail-row--${mode}${selected ? ' thread-item-active' : ''}`} data-row-key={thread.id} data-sidebar-mode={mode} data-has-focus={thread.focus_post_id ? 'true' : undefined} style={{ minHeight: hasRowOverride ? 'var(--sidebar-row-h)' : `${spec.height}px` }}>
      <button type="button" className="rail-row__open" aria-current={selected} onClick={() => onSelect(thread.id)}>
        <RowTitlePreview avatar={<ThreadAvatar isBot={thread.is_bot} fromWebhook={thread.from_webhook} overrideIconUrl={thread.override_icon_url} isDm={Boolean(thread.is_dm || thread.channel_type === 'D')} userId={thread.peer_user_id || thread.author_id || undefined} displayName={isDm ? peerName : (displayPeerName(thread.author_name) || title)} fallbackName={isDm ? 'Личная переписка' : title} />} title={title} preview={previewLabel} previewLines={spec.previewLines} />
        <RowMetaFooter rowId={thread.id} placeLabel={placeLabel} placeTestId={`thread-row-place-${thread.id}`}
          pillNode={showPill && pill ? <span className={pill.cls} title={pill.title}><span className={`status-dot status-dot--${pill.tone}`} aria-hidden="true" /><PillIconView icon={pill.icon} /><span>{pill.text}</span></span> : null}
          replyCount={thread.reply_count} timeLabel={timestamp?.label} timeDateTime={timestamp?.dateTime} unread={unread} />
      </button>
      <div className="rail-row__actions">
        <RowNotifyToggles rowKey={thread.id} notifyEnabled={rowNotify.notifyEnabled} soundEnabled={rowNotify.soundEnabled} onToggleNotify={rowNotify.toggleNotify} onToggleSound={rowNotify.toggleSound} />
        {isUiPinned(thread) && <span className="row-pin-indicator" data-testid="thread-pin-badge" title="Закреплено"><PinIcon size={12} aria-hidden /></span>}
        {rightActionSlot}
        <DotMenu items={menuItems} label="Действия с тредом" rowKey={thread.id} testId={`thread-dot-menu-${thread.id}`} menuTestId={`thread-dot-menu-surface-${thread.id}`} />
      </div>
    </div>
  );
});
