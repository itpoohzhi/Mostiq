import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { apiFetch } from '../../api/client';
import { type ChannelSummary, type ThreadSummary } from '../../api';
import { displayChannelLabel } from '../../lib/displayLabel';
import { AlertTriangleIcon, HashIcon, MessageSquareIcon } from '../icons';
import { DotMenu, type MenuItem } from '../menu/DotMenu';
import { copyToClipboardSafe, openSafeExternal, safeMmOrigin } from '../menu/menuActions';
import { RowNotifyToggles } from './RowNotifyToggles';
import { useRowNotify } from './useRowNotify';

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
  onShowTechDetails?: (channel: ChannelSummary) => void;
}

export function buildChannelMenuItems(
  channel: ChannelSummary, notifyEnabled: boolean, channelUrl: string,
  onToggle: (next: boolean) => void, onNotice?: (msg: string) => void, onShowTechDetails?: (channel: ChannelSummary) => void,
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
    { kind: 'separator', id: 'sep-channel-tech' },
    {
      id: 'copy-channel-id', label: 'Скопировать ID канала',
      onSelect: () => { void copyToClipboardSafe(channel.id).then((ok) => onNotice?.(ok ? 'ID канала скопирован' : 'Не удалось скопировать ID')); },
    },
    {
      id: 'channel-tech-details', label: 'Технические сведения',
      onSelect: () => {
        if (onShowTechDetails) { onShowTechDetails(channel); return; }
        void apiFetch<Record<string, unknown>>(`/channels/${encodeURIComponent(channel.id)}/diagnostics`)
          .then((d) => onNotice?.(`Постов: ${d.post_count ?? '—'}, фаза: ${d.index_phase ?? '—'}`))
          .catch(() => onNotice?.('Технические сведения недоступны'));
      },
    },
  ];
}

export const ChannelRowItem = memo(function ChannelRowItem({
  channel, isDm, onSelect, rightActionSlot, mmUrl = '', onToggleNotify, onReload, onNotice, onShowTechDetails,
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

  const rowNotify = useRowNotify({ scope: 'channel', id: channel.id, initialNotify: notifyEnabled, initialSound: channel.sound_enabled !== 0, onReload, onNotice });
  const menuItems = useMemo(
    () => buildChannelMenuItems(channel, notifyEnabled, channelUrl, handleToggleNotify, onNotice, onShowTechDetails),
    [channel, notifyEnabled, channelUrl, handleToggleNotify, onNotice, onShowTechDetails],
  );

  return (
    <div className="rail-row rail-row-grid channel-item" data-row-key={rowKey}>
      <button type="button" data-testid={`channel-item-${channel.id}`} className="rail-row__open channel-item__open" title={label} aria-label={label} onClick={() => onSelect(channel)}>
        <span className="channel-item__icon" aria-hidden="true">{isDm ? <MessageSquareIcon size={14} aria-hidden /> : <HashIcon size={14} aria-hidden />}</span>
        <span className="channel-item__name thread-title">{name}</span>
        {channel.is_alert ? <span className="alert-badge" title="Alert-канал" aria-hidden="true"><AlertTriangleIcon size={12} aria-hidden /></span> : null}
        <span className="channel-count tabular-nums">{channel.threads_count}</span>
      </button>
      <div className="rail-row__actions">
        <RowNotifyToggles rowKey={rowKey} notifyEnabled={rowNotify.notifyEnabled} soundEnabled={rowNotify.soundEnabled} onToggleNotify={rowNotify.toggleNotify} onToggleSound={rowNotify.toggleSound} />
        {rightActionSlot ?? <DotMenu items={menuItems} label={`Меню канала ${name}`} rowKey={rowKey} testId={`channel-dot-menu-${channel.id}`} menuTestId={`channel-dot-menu-surface-${channel.id}`} />}
      </div>
    </div>
  );
});

export { TopicRowItem, type TopicRowProps } from './TopicRow';
