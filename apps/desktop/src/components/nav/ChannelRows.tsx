import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { apiFetch } from '../../api/client';
import { type ChannelSummary, type ThreadSummary } from '../../api';
import { displayChannelLabel, displayThreadTitle, isRawTechnicalId } from '../../lib/displayLabel';
import { formatTopicTimestamp } from '../../lib/formatTopicTime';
import { AlertTriangleIcon, BellOffIcon, HashIcon, MessageSquareIcon } from '../icons';
import { DotMenu, type MenuItem } from '../menu/DotMenu';
import { copyToClipboardSafe, openSafeExternal, safeMmOrigin } from '../menu/menuActions';

export type BrowserRow =
  | { kind: 'group-header'; key: string; title: string }
  | { kind: 'channel'; key: string; channel: ChannelSummary; isDm: boolean }
  | { kind: 'topic'; key: string; topic: ThreadSummary };

const NO_MM_REASON = 'URL Mattermost не настроен или небезопасен';

export function formatChannelName(channel: ChannelSummary): string {
  return displayChannelLabel({
    resolved_display_name: channel.display_name, channel_name: channel.name,
    is_dm: channel.type === 'D', kind: channel.type,
  });
}

export function buildSafeChannelUrl(mmUrl: string, channel: Pick<ChannelSummary, 'id' | 'name'>): string {
  const origin = safeMmOrigin(mmUrl);
  const slug = String(channel.name || channel.id || '').trim();
  return origin && slug ? `${origin}/channels/${encodeURIComponent(slug)}` : '';
}

/** Flattens channel groups or channel topics into a single virtualizable row list. */
export function buildChannelBrowserRows(channels: ChannelSummary[], activeChannel: ChannelSummary | null, topics: ThreadSummary[]): BrowserRow[] {
  if (activeChannel) return topics.map((topic) => ({ kind: 'topic', key: `topic-${topic.id}`, topic }));
  const groups = [
    { title: 'Каналы', list: channels.filter((c) => c.type !== 'D'), isDm: false },
    { title: 'Личные сообщения (ЛС)', list: channels.filter((c) => c.type === 'D'), isDm: true },
  ].filter((grp) => grp.list.length > 0);
  const rows: BrowserRow[] = [];
  for (const grp of groups) {
    rows.push({ kind: 'group-header', key: `group-${grp.title}`, title: grp.title });
    for (const channel of grp.list) rows.push({ kind: 'channel', key: `ch-${channel.id}`, channel, isDm: grp.isDm });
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
  mmUrl?: string;
  onToggleNotify?: (channel: ChannelSummary, enabled: boolean) => void | Promise<void>;
  onReload?: () => void;
  onNotice?: (message: string) => void;
}

function buildChannelMenuItems(
  notifyEnabled: boolean, channelUrl: string, onToggle: (next: boolean) => void, onNotice?: (msg: string) => void,
): MenuItem[] {
  const noMm = channelUrl ? undefined : NO_MM_REASON;
  return [
    {
      id: 'channel-notify-toggle', checked: notifyEnabled,
      label: notifyEnabled ? 'Уведомления канала: выключить' : 'Уведомления канала: включить',
      onSelect: () => onToggle(!notifyEnabled),
    },
    { kind: 'separator', id: 'sep-channel-links' },
    {
      id: 'copy-channel-link', label: 'Копировать ссылку канала', disabled: !channelUrl, reason: noMm,
      onSelect: () => { void copyToClipboardSafe(channelUrl).then((ok) => onNotice?.(ok ? 'Ссылка канала скопирована' : 'Не удалось скопировать ссылку')); },
    },
    {
      id: 'open-channel-mm', label: 'Открыть канал в MM', disabled: !channelUrl, reason: noMm,
      onSelect: () => { void openSafeExternal(channelUrl).then((ok) => { if (!ok) onNotice?.('Мост открытия ссылок недоступен'); }); },
    },
  ];
}

export const ChannelRowItem = memo(function ChannelRowItem({
  channel, isDm, onSelect, rightActionSlot, mmUrl = '', onToggleNotify, onReload, onNotice,
}: ChannelRowProps) {
  const [localNotify, setLocalNotify] = useState<{ id: string; base: number | undefined; enabled: boolean } | null>(null);
  const notifyEnabled = localNotify && localNotify.id === channel.id && localNotify.base === channel.notify_enabled
    ? localNotify.enabled : channel.notify_enabled !== 0;
  const name = formatChannelName(channel);
  const label = `Канал ${name}, топиков: ${channel.threads_count}`;
  const rowKey = `ch-${channel.id}`;
  const channelUrl = buildSafeChannelUrl(mmUrl, channel);

  const handleToggleNotify = useCallback((next: boolean) => {
    setLocalNotify({ id: channel.id, base: channel.notify_enabled, enabled: next });
    const done = onToggleNotify
      ? Promise.resolve(onToggleNotify(channel, next))
      : apiFetch(`/channels/${encodeURIComponent(channel.id)}/notifications`, { method: 'PATCH', body: { notify_enabled: next ? 1 : 0 } })
        .then(() => { onReload?.(); onNotice?.(next ? 'Уведомления канала включены' : 'Уведомления канала выключены'); });
    void done.catch(() => { setLocalNotify(null); onNotice?.('Не удалось изменить уведомления канала'); });
  }, [channel, onToggleNotify, onReload, onNotice]);

  const menuItems = useMemo(() => buildChannelMenuItems(notifyEnabled, channelUrl, handleToggleNotify, onNotice), [notifyEnabled, channelUrl, handleToggleNotify, onNotice]);

  return (
    <div className="rail-row channel-item" data-row-key={rowKey}>
      <button type="button" data-testid={`channel-item-${channel.id}`} className="rail-row__open channel-item__open" title={label} aria-label={label} onClick={() => onSelect(channel)}>
        <span className="channel-item__icon" aria-hidden="true">{isDm ? <MessageSquareIcon size={14} aria-hidden /> : <HashIcon size={14} aria-hidden />}</span>
        <span className="channel-item__name thread-title">{name}</span>
        {channel.is_alert ? <span className="alert-badge" title="Alert-канал" aria-hidden="true"><AlertTriangleIcon size={12} aria-hidden /></span> : null}
        {!notifyEnabled ? <span className="muted-badge" title="Уведомления отключены" aria-hidden="true"><BellOffIcon size={12} aria-hidden /></span> : null}
        <span className="channel-count tabular-nums">{channel.threads_count}</span>
      </button>
      <div className="rail-row__actions">
        {rightActionSlot ?? <DotMenu items={menuItems} label={`Меню канала ${name}`} rowKey={rowKey} testId={`channel-dot-menu-${channel.id}`} menuTestId={`channel-dot-menu-surface-${channel.id}`} />}
      </div>
    </div>
  );
});

export interface TopicRowProps { topic: ThreadSummary; selected: boolean; onSelect: (id: string) => void; rightActionSlot?: ReactNode; }

export const TopicRowItem = memo(function TopicRowItem({ topic, selected, onSelect, rightActionSlot }: TopicRowProps) {
  const title = displayThreadTitle({ title: isRawTechnicalId(topic.title) ? topic.resolved_display_name : topic.title, preview: topic.preview, is_dm: topic.is_dm });
  const unread = topic.unread_count ?? topic.unread ?? 0;
  const timeLabel = formatTopicTimestamp(topic.last_post_at);
  return (
    <div className={selected ? 'rail-row thread-item thread-item-active' : 'rail-row thread-item'} data-row-key={`topic-${topic.id}`}>
      <button type="button" data-testid={`channel-topic-${topic.id}`} className="rail-row__open" aria-current={selected} title={title} onClick={() => onSelect(topic.id)}>
        <span className="thread-title">{title}</span>
        <span className="thread-meta">{unread > 0 ? <>непрочитано: <span className="tabular-nums">{unread}</span></> : 'топик'}</span>
        {timeLabel ? (
          <time className="topic-time tabular-nums" dateTime={new Date(topic.last_post_at && topic.last_post_at < 1e12 ? topic.last_post_at * 1000 : (topic.last_post_at ?? 0)).toISOString()} title="Последнее сообщение">{timeLabel}</time>
        ) : null}
      </button>
      <div className="rail-row__actions">{rightActionSlot ?? null}</div>
    </div>
  );
});
