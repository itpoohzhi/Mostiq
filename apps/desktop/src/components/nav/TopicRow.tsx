// W2-05 (AD-005, REQ-02/03): строка топика фиксированной высоты SIDEBAR_ROW_SPEC,
// клампленный first_preview (без заглушки «топик»), мини-иконки уведомлений и звука.
import { memo, type CSSProperties, type ReactNode } from 'react';
import { type SidebarMode, type ThreadSummary } from '../../api';
import { displayThreadTitle, isRawTechnicalId } from '../../lib/displayLabel';
import { formatTopicTimestamp } from '../../lib/formatTopicTime';
import { BellIcon, BellOffIcon } from '../icons';
import { VolumeIcon, VolumeOffIcon } from '../SoundIcons';
import { SIDEBAR_ROW_SPEC } from './ThreadRow';
import { RowNotifyToggles } from './RowNotifyToggles';
import { useRowNotify } from './useRowNotify';

export interface TopicRowProps {
  topic: ThreadSummary;
  selected: boolean;
  onSelect: (id: string) => void;
  rightActionSlot?: ReactNode;
  sidebarMode?: SidebarMode;
}

const PREVIEW_STYLE: Record<1 | 2, CSSProperties> = {
  1: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.35 },
  2: { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden', whiteSpace: 'normal', lineHeight: 1.35 },
};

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

export const TopicRowItem = memo(function TopicRowItem({ topic, selected, onSelect, rightActionSlot, sidebarMode }: TopicRowProps) {
  const mode: SidebarMode = sidebarMode ?? 'normal';
  const spec = SIDEBAR_ROW_SPEC[mode];
  const title = displayThreadTitle({ title: isRawTechnicalId(topic.title) ? topic.resolved_display_name : topic.title, preview: topic.preview, is_dm: topic.is_dm });
  const unread = topic.unread_count ?? topic.unread ?? 0;
  const preview = previewText(topic);
  const timeLabel = formatTopicTimestamp(topic.last_post_at);
  const dateTime = topicDate(topic);
  const notifyOn = flagOn(topic.notify_enabled ?? topic.channel_notify_enabled) && !topic.muted;
  const soundOn = notifyOn && flagOn(topic.sound_enabled ?? topic.channel_sound_enabled);
  const rowNotify = useRowNotify({ scope: 'thread', id: topic.id, initialNotify: notifyOn, initialSound: soundOn });
  const previewLines: 1 | 2 = spec.previewLines >= 2 ? 2 : 1;
  const topicHeight = Math.max(spec.height, previewLines === 2 ? 96 : 76);
  return (
    <div className={selected ? 'rail-row rail-row-grid thread-item thread-item-active' : 'rail-row rail-row-grid thread-item'} data-row-key={`topic-${topic.id}`} data-sidebar-mode={mode} style={{ height: `${topicHeight}px` }}>
      <button type="button" data-testid={`channel-topic-${topic.id}`} className="rail-row__open topic-row__open" aria-current={selected} title={title} onClick={() => onSelect(topic.id)}>
        <span className="thread-title">{title}</span>
        <span className="thread-meta-row">
          <span className="thread-meta">
            <span className="topic-status-icons" aria-hidden="true">
              {rowNotify.notifyEnabled ? <BellIcon size={11} /> : <BellOffIcon size={11} />}
              {rowNotify.soundEnabled ? <VolumeIcon size={11} /> : <VolumeOffIcon size={11} />}
            </span>
            {unread > 0 ? <>непрочитано: <span className="tabular-nums">{unread}</span></> : null}
          </span>
          {timeLabel && dateTime ? <time className="topic-time tabular-nums" dateTime={dateTime} title="Последнее сообщение">{timeLabel}</time> : null}
        </span>
        {preview ? <span className="thread-preview topic-preview" data-preview-lines={previewLines} style={PREVIEW_STYLE[previewLines]}>{preview}</span> : null}
      </button>
      <div className="rail-row__actions">
        <RowNotifyToggles rowKey={`topic-${topic.id}`} notifyEnabled={rowNotify.notifyEnabled} soundEnabled={rowNotify.soundEnabled} onToggleNotify={rowNotify.toggleNotify} onToggleSound={rowNotify.toggleSound} />
        {rightActionSlot ?? null}
      </div>
    </div>
  );
});
