import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { apiFetch } from '../../api/client';
import type { ChannelSummary } from '../../api';
import { AlertTriangleIcon, BellOffIcon, GlobeIcon, LockIcon, MessageSquareIcon, PencilIcon } from '../icons';
import { DotMenu, type MenuItem } from '../menu/DotMenu';
import { copyToClipboardSafe, openSafeExternal } from '../menu/menuActions';
import { buildSafeChannelUrl, formatChannelName } from './ChannelRows';

export interface ChannelTreeRowProps {
  channel: ChannelSummary;
  hasDraft?: boolean;
  onSelect: (channel: ChannelSummary) => void;
  rightActionSlot?: ReactNode;
  mmUrl?: string;
  onReload?: () => void;
  onNotice?: (message: string) => void;
}

function ChannelTypeGlyph({ type }: { type: string }) {
  if (type === 'D' || type === 'G') return <MessageSquareIcon size={14} aria-hidden />;
  if (type === 'P') return <LockIcon size={14} aria-hidden />;
  return <GlobeIcon size={14} aria-hidden />;
}

function buildMenuItems(notifyEnabled: boolean, channelUrl: string, onToggle: (next: boolean) => void, onNotice?: (msg: string) => void): MenuItem[] {
  const reason = channelUrl ? undefined : 'URL Mattermost не настроен или небезопасен';
  return [
    { id: 'channel-notify-toggle', checked: notifyEnabled, label: notifyEnabled ? 'Уведомления канала: выключить' : 'Уведомления канала: включить', onSelect: () => onToggle(!notifyEnabled) },
    { kind: 'separator', id: 'sep-channel-links' },
    { id: 'copy-channel-link', label: 'Копировать ссылку канала', disabled: !channelUrl, reason, onSelect: () => { void copyToClipboardSafe(channelUrl).then((ok) => onNotice?.(ok ? 'Ссылка скопирована' : 'Не удалось скопировать')); } },
    { id: 'open-channel-mm', label: 'Открыть канал в MM', disabled: !channelUrl, reason, onSelect: () => { void openSafeExternal(channelUrl).then((ok) => { if (!ok) onNotice?.('Мост открытия ссылок недоступен'); }); } },
  ];
}

export const ChannelTreeRow = memo(function ChannelTreeRow({
  channel, hasDraft = false, onSelect, rightActionSlot, mmUrl = '', onReload, onNotice,
}: ChannelTreeRowProps) {
  const [localNotify, setLocalNotify] = useState<{ id: string; base: number | undefined; enabled: boolean } | null>(null);
  const notifyEnabled = localNotify && localNotify.id === channel.id && localNotify.base === channel.notify_enabled ? localNotify.enabled : channel.notify_enabled !== 0;
  const unread = Math.max(Number(channel.unread_count ?? 0), Number(channel.unread_threads ?? 0));
  const isUnread = unread > 0;
  const name = formatChannelName(channel);
  const rowKey = `ch-${channel.id}`;
  const channelUrl = buildSafeChannelUrl(mmUrl, channel);

  const handleToggleNotify = useCallback((next: boolean) => {
    setLocalNotify({ id: channel.id, base: channel.notify_enabled, enabled: next });
    void apiFetch(`/channels/${encodeURIComponent(channel.id)}/notifications`, { method: 'PATCH', body: { notify_enabled: next ? 1 : 0 } })
      .then(() => { onReload?.(); onNotice?.(next ? 'Уведомления канала включены' : 'Уведомления канала выключены'); })
      .catch(() => { setLocalNotify(null); onNotice?.('Не удалось изменить уведомления канала'); });
  }, [channel.id, channel.notify_enabled, onReload, onNotice]);

  const menuItems = useMemo(() => buildMenuItems(notifyEnabled, channelUrl, handleToggleNotify, onNotice), [notifyEnabled, channelUrl, handleToggleNotify, onNotice]);
  const ariaLabel = `Канал ${name}${isUnread ? `, непрочитано ${unread}` : ''}, топиков: ${channel.threads_count}`;

  return (
    <div className={`rail-row channel-item channel-tree-row${isUnread ? ' is-unread' : ''}`} data-row-key={rowKey}>
      <button type="button" data-testid={`channel-item-${channel.id}`} className="rail-row__open channel-item__open" title={ariaLabel} aria-label={ariaLabel} onClick={() => onSelect(channel)}>
        <span className="channel-item__icon" aria-hidden="true"><ChannelTypeGlyph type={channel.type} /></span>
        <span className="channel-item__name thread-title">{name}</span>
        {hasDraft && <span className="channel-draft-icon" data-testid={`channel-draft-icon-${channel.id}`} title="Есть черновик" aria-hidden="true"><PencilIcon size={12} aria-hidden /></span>}
        {channel.is_alert ? <span className="alert-badge" title="Alert-канал" aria-hidden="true"><AlertTriangleIcon size={12} aria-hidden /></span> : null}
        {!notifyEnabled ? <span className="muted-badge" title="Уведомления отключены" aria-hidden="true"><BellOffIcon size={12} aria-hidden /></span> : null}
        {isUnread ? <span className="channel-unread-pill tabular-nums" data-testid={`channel-unread-${channel.id}`}>{unread}</span>
          : <span className="channel-count tabular-nums">{channel.threads_count}</span>}
      </button>
      <div className="rail-row__actions">
        {rightActionSlot ?? <DotMenu items={menuItems} label={`Меню канала ${name}`} rowKey={rowKey} testId={`channel-dot-menu-${channel.id}`} menuTestId={`channel-dot-menu-surface-${channel.id}`} />}
      </div>
    </div>
  );
});
