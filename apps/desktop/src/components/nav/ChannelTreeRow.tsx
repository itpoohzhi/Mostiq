import { memo, useCallback, useMemo, useState, type ReactNode } from 'react';
import { isUiPinned } from '../../api/pinTypes';
import { apiFetch } from '../../api/client';
import type { ChannelCategory, ChannelSummary } from '../../api';
import { PinIcon, AlertTriangleIcon, GlobeIcon, LockIcon, MessageSquareIcon, PencilIcon } from '../icons';
import { DotMenu } from '../menu/DotMenu';
import { buildChannelMenuItems, buildSafeChannelUrl, formatChannelName, moveDmChannelCategory, NewCategoryDialog } from './ChannelRows';
import { RowNotifyToggles } from './RowNotifyToggles';
import { useRowNotify } from './useRowNotify';

export interface ChannelTreeRowProps {
  channel: ChannelSummary;
  hasDraft?: boolean;
  isFavorite?: boolean;
  categories?: ChannelCategory[];
  onSelect: (channel: ChannelSummary) => void;
  rightActionSlot?: ReactNode;
  mmUrl?: string;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onShowTechDetails?: (channel: ChannelSummary) => void;
}

function ChannelTypeGlyph({ type }: { type: string }) {
  if (type === 'D' || type === 'G') return <MessageSquareIcon size={14} aria-hidden />;
  if (type === 'P') return <LockIcon size={14} aria-hidden />;
  return <GlobeIcon size={14} aria-hidden />;
}

export const ChannelTreeRow = memo(function ChannelTreeRow({
  channel, hasDraft = false, isFavorite, categories, onSelect, rightActionSlot, mmUrl = '', onReload, onNotice, onShowTechDetails,
}: ChannelTreeRowProps) {
  const [localNotify, setLocalNotify] = useState<{ id: string; base: number | undefined; enabled: boolean } | null>(null);
  const [newCatOpen, setNewCatOpen] = useState(false);
  const notifyEnabled = localNotify && localNotify.id === channel.id && localNotify.base === channel.notify_enabled ? localNotify.enabled : channel.notify_enabled !== 0;
  const rowNotify = useRowNotify({ scope: 'channel', id: channel.id, initialNotify: notifyEnabled, initialSound: channel.sound_enabled !== 0, onReload, onNotice });
  const unread = Math.max(Number(channel.unread_count ?? 0), Number(channel.unread_threads ?? 0));
  const mentions = Number((channel as { mentions_count?: number }).mentions_count ?? 0);
  const isUnread = unread > 0;
  const unreadLabel = unread > 99 ? '99+' : String(unread);
  const name = formatChannelName(channel);
  const rowKey = `ch-${channel.id}`;
  const channelUrl = buildSafeChannelUrl(mmUrl, channel);

  const handleToggleNotify = useCallback((next: boolean) => {
    setLocalNotify({ id: channel.id, base: channel.notify_enabled, enabled: next });
    void apiFetch(`/channels/${encodeURIComponent(channel.id)}/notifications`, { method: 'PATCH', body: { notify_enabled: next ? 1 : 0 } })
      .then(() => { onReload?.(); onNotice?.(next ? 'Уведомления канала включены' : 'Уведомления канала выключены'); })
      .catch(() => { setLocalNotify(null); onNotice?.('Не удалось изменить уведомления канала'); });
  }, [channel.id, channel.notify_enabled, onReload, onNotice]);

  const menuItems = useMemo(
    () => buildChannelMenuItems(channel, notifyEnabled, channelUrl, handleToggleNotify, onNotice, onShowTechDetails, { isFavorite, categories, onReload, onRequestNewCategory: () => setNewCatOpen(true) }),
    [channel, notifyEnabled, channelUrl, handleToggleNotify, onNotice, onShowTechDetails, isFavorite, categories, onReload],
  );
  const ariaLabel = `Канал ${name}${isUnread ? `, непрочитано ${unread}` : ''}, топиков: ${channel.threads_count}`;

  return (
    <div className={`rail-row rail-row-grid channel-item channel-tree-row${isUnread ? ' is-unread' : ''}`} data-row-key={rowKey}>
      <button type="button" data-testid={`channel-item-${channel.id}`} className="rail-row__open channel-item__open" title={ariaLabel} aria-label={ariaLabel} onClick={() => onSelect(channel)}>
        <span className="channel-item__icon" aria-hidden="true"><ChannelTypeGlyph type={channel.type} /></span>
        <span className="channel-item__name thread-title">{name}</span>
        {isUiPinned(channel) && <span className="row-pin-indicator" data-testid="channel-pin-badge" title="Закреплено"><PinIcon size={12} aria-hidden /></span>}
        {hasDraft && <span className="channel-draft-icon" data-testid={`channel-draft-icon-${channel.id}`} title="Есть черновик" aria-hidden="true"><PencilIcon size={12} aria-hidden /></span>}
        {channel.is_alert ? <span className="alert-badge" title="Alert-канал" aria-hidden="true"><AlertTriangleIcon size={12} aria-hidden /></span> : null}
        {isUnread ? (
          <span className={`channel-unread-pill tabular-nums${mentions > 0 ? ' channel-unread-pill--mention' : ''}`} data-testid={`channel-unread-${channel.id}`}>
            {unreadLabel}
          </span>
        ) : <span className="channel-count tabular-nums">{channel.threads_count}</span>}
      </button>
      <div className="rail-row__actions">
        <RowNotifyToggles rowKey={rowKey} notifyEnabled={rowNotify.notifyEnabled} soundEnabled={rowNotify.soundEnabled} onToggleNotify={rowNotify.toggleNotify} onToggleSound={rowNotify.toggleSound} />
        {rightActionSlot ?? <DotMenu items={menuItems} label={`Меню канала ${name}`} rowKey={rowKey} testId={`channel-dot-menu-${channel.id}`} menuTestId={`channel-dot-menu-surface-${channel.id}`} />}
      </div>
      <NewCategoryDialog open={newCatOpen} onClose={() => setNewCatOpen(false)} onSubmit={(displayName) => { void moveDmChannelCategory(channel, { displayName }, onReload, onNotice); }} />
    </div>
  );
});
