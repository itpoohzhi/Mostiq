import { memo, type ReactNode } from 'react';
import { type ChannelSummary, type ThreadSummary } from '../../api';
import { displayChannelLabel, displayThreadTitle, isRawTechnicalId } from '../../lib/displayLabel';
import { AlertTriangleIcon, BellOffIcon, HashIcon, MessageSquareIcon } from '../icons';

export type BrowserRow =
  | { kind: 'group-header'; key: string; title: string }
  | { kind: 'channel'; key: string; channel: ChannelSummary; isDm: boolean }
  | { kind: 'topic'; key: string; topic: ThreadSummary };

export function formatChannelName(channel: ChannelSummary): string {
  return displayChannelLabel({
    resolved_display_name: channel.display_name,
    channel_name: channel.name,
    is_dm: channel.type === 'D',
    kind: channel.type,
  });
}

/** Flattens channel groups or channel topics into a single virtualizable row list. */
export function buildChannelBrowserRows(
  channels: ChannelSummary[],
  activeChannel: ChannelSummary | null,
  topics: ThreadSummary[],
): BrowserRow[] {
  if (activeChannel) {
    return topics.map((topic) => ({ kind: 'topic', key: `topic-${topic.id}`, topic }));
  }
  const groups = [
    { title: 'Каналы', list: channels.filter((c) => c.type !== 'D'), isDm: false },
    { title: 'Личные сообщения (ЛС)', list: channels.filter((c) => c.type === 'D'), isDm: true },
  ].filter((grp) => grp.list.length > 0);

  const rows: BrowserRow[] = [];
  for (const grp of groups) {
    rows.push({ kind: 'group-header', key: `group-${grp.title}`, title: grp.title });
    for (const channel of grp.list) {
      rows.push({ kind: 'channel', key: `ch-${channel.id}`, channel, isDm: grp.isDm });
    }
  }
  return rows;
}

export const ChannelGroupHeader = memo(function ChannelGroupHeader({ title }: { title: string }) {
  return <p className="channel-section-title">{title}</p>;
});

export interface ChannelRowProps {
  channel: ChannelSummary;
  isDm: boolean;
  onSelect: (channel: ChannelSummary) => void;
  rightActionSlot?: ReactNode;
}

export const ChannelRowItem = memo(function ChannelRowItem({ channel, isDm, onSelect, rightActionSlot }: ChannelRowProps) {
  const name = formatChannelName(channel);
  const label = `Канал ${name}, топиков: ${channel.threads_count}`;

  return (
    <div className="rail-row channel-item">
      <button
        type="button"
        data-testid={`channel-item-${channel.id}`}
        className="rail-row__open channel-item__open"
        title={label}
        aria-label={label}
        onClick={() => onSelect(channel)}
      >
        <span className="channel-item__icon" aria-hidden="true">
          {isDm ? <MessageSquareIcon size={14} aria-hidden /> : <HashIcon size={14} aria-hidden />}
        </span>
        <span className="channel-item__name thread-title">{name}</span>
        {channel.is_alert ? (
          <span className="alert-badge" title="Alert-канал" aria-hidden="true">
            <AlertTriangleIcon size={12} aria-hidden />
          </span>
        ) : null}
        {channel.notify_enabled === 0 ? (
          <span className="muted-badge" title="Уведомления отключены" aria-hidden="true">
            <BellOffIcon size={12} aria-hidden />
          </span>
        ) : null}
        <span className="channel-count tabular-nums">{channel.threads_count}</span>
      </button>
      <div className="rail-row__actions">{rightActionSlot ?? null}</div>
    </div>
  );
});

export interface TopicRowProps {
  topic: ThreadSummary;
  selected: boolean;
  onSelect: (id: string) => void;
  rightActionSlot?: ReactNode;
}

export const TopicRowItem = memo(function TopicRowItem({ topic, selected, onSelect, rightActionSlot }: TopicRowProps) {
  const title = displayThreadTitle({
    title: isRawTechnicalId(topic.title) ? topic.resolved_display_name : topic.title,
    preview: topic.preview,
    is_dm: topic.is_dm,
  });
  const unread = topic.unread_count ?? topic.unread ?? 0;

  return (
    <div className={selected ? 'rail-row thread-item thread-item-active' : 'rail-row thread-item'}>
      <button
        type="button"
        data-testid={`channel-topic-${topic.id}`}
        className="rail-row__open"
        aria-current={selected}
        title={title}
        onClick={() => onSelect(topic.id)}
      >
        <span className="thread-title">{title}</span>
        <span className="thread-meta">
          {unread > 0 ? <>непрочитано: <span className="tabular-nums">{unread}</span></> : 'топик'}
        </span>
      </button>
      <div className="rail-row__actions">{rightActionSlot ?? null}</div>
    </div>
  );
});
