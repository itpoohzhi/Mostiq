import { PinIcon } from '../icons';
// W2-05 (AD-005, REQ-02/03): строка топика фиксированной высоты SIDEBAR_ROW_SPEC,
// клампленный first_preview (без заглушки «топик»), мини-иконки уведомлений и звука.
// UX v5 REQ-01 & UX v6 REQ-01/02/04: дата/время и счётчик непрочитанных (без reply_count fallback), безопасный Markdown.
import { isUiPinned } from '../../api/pinTypes';
import { DotMenu } from '../menu/DotMenu';
import { buildThreadMenuItems } from '../menu/threadMenuItems';
import { memo, type ReactNode } from 'react';
import { type SidebarMode, type ThreadSummary } from '../../api';
import { displayPeerName, displayThreadTitle, isRawTechnicalId } from '../../lib/displayLabel';
import { formatTopicTimestamp } from '../../lib/formatTopicTime';
import { resolveUnreadCount } from '../../lib/unreadCount';
import { ThreadAvatar } from '../avatar/ThreadAvatar';
import { SIDEBAR_ROW_SPEC } from './ThreadRow';
import { RowMetaFooter } from './RowMetaFooter';
import { RowNotifyToggles } from './RowNotifyToggles';
import { RowTitlePreview } from './RowTitlePreview';
import { useRowNotify } from './useRowNotify';

export interface TopicRowProps {
  topic: ThreadSummary;
  selected: boolean;
  onSelect: (id: string) => void;
  rightActionSlot?: ReactNode;
  sidebarMode?: SidebarMode;
  onReload?: () => void;
  onNotice?: (message: string) => void;
}

function flagOn(value?: number | boolean | null): boolean {
  return value == null ? true : Boolean(value);
}

function previewText(topic: ThreadSummary): string {
  const raw = topic.first_preview ?? topic.preview ?? '';
  const value = raw.trim();
  return value && !isRawTechnicalId(value) ? value : '';
}

function topicDate(topic: ThreadSummary): string | null {
  const ts = topic.last_post_at;
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null;
  const date = new Date(ts < 1e12 ? ts * 1000 : ts);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export const TopicRowItem = memo(function TopicRowItem({ topic, selected, onSelect, rightActionSlot, sidebarMode, onReload, onNotice }: TopicRowProps) {
  const mode: SidebarMode = sidebarMode ?? 'normal';
  const spec = SIDEBAR_ROW_SPEC[mode];
  const title = displayThreadTitle({ title: isRawTechnicalId(topic.title) ? topic.resolved_display_name : topic.title, preview: topic.preview, is_dm: topic.is_dm, peer_name: topic.peer_name, title_locked: topic.title_locked, passport_title: topic.passport_title, first_preview: topic.first_preview });
  const unread = resolveUnreadCount(topic);
  const preview = previewText(topic);
  const timeLabel = formatTopicTimestamp(topic.last_post_at);
  const dateTime = topicDate(topic);
  const notifyOn = flagOn(topic.notify_enabled ?? topic.channel_notify_enabled) && !topic.muted;
  const soundOn = notifyOn && flagOn(topic.sound_enabled ?? topic.channel_sound_enabled);
  const rowNotify = useRowNotify({ scope: 'thread', id: topic.id, initialNotify: notifyOn, initialSound: soundOn });
  const previewLines: 1 | 2 = spec.previewLines >= 2 ? 2 : 1;
  const topicHeight = Math.max(spec.height, previewLines === 2 ? 96 : 76);
  return (
    <div className={selected ? 'rail-row rail-row-grid thread-item thread-item-active' : 'rail-row rail-row-grid thread-item'} data-row-key={`topic-${topic.id}`} data-sidebar-mode={mode} style={{ height: `${topicHeight}px`, minHeight: `${topicHeight}px` }}>
      <button type="button" data-testid={`channel-topic-${topic.id}`} className="rail-row__open topic-row__open" aria-current={selected} title={title} onClick={() => onSelect(topic.id)}>
        <RowTitlePreview avatar={<ThreadAvatar isBot={topic.is_bot} fromWebhook={topic.from_webhook} overrideIconUrl={topic.override_icon_url} isDm={Boolean(topic.is_dm || topic.channel_type === 'D')} userId={topic.peer_user_id || topic.author_id || undefined} displayName={displayPeerName(topic.is_dm ? topic.peer_name : topic.peer_name || topic.author_name) || title} fallbackName={title} />} title={title} preview={preview} previewLines={previewLines} previewClassName="thread-preview topic-preview" />
        <RowMetaFooter rowId={topic.id} unread={unread} timeLabel={timeLabel} timeDateTime={dateTime} timeClassName="topic-time tabular-nums" />
      </button>
      <div className="rail-row__actions">
        <RowNotifyToggles rowKey={`topic-${topic.id}`} notifyEnabled={rowNotify.notifyEnabled} soundEnabled={rowNotify.soundEnabled} onToggleNotify={rowNotify.toggleNotify} onToggleSound={rowNotify.toggleSound} />
        {isUiPinned(topic) && <span className="row-pin-indicator" data-testid="thread-pin-badge" title="Закреплено"><PinIcon size={12} aria-hidden /></span>}
        {rightActionSlot ?? <DotMenu items={buildThreadMenuItems({ threadId: topic.id, channelId: topic.channel_id ?? undefined, pinned: topic.pinned, uiPinned: isUiPinned(topic), onReload, onNotice })} label="Действия с тредом" rowKey={`topic-${topic.id}`} /> }
      </div>
    </div>
  );
});
