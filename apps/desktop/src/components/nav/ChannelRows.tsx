import { memo, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { isUiPinned } from '../../api/pinTypes';
import { pinEntity, unpinEntity } from '../../api/pins';
import { sortChannelsAlphabetically } from './channelSort';
import { apiFetch } from '../../api/client';
import type { ChannelCategory, ChannelSummary, ThreadSummary } from '../../api';
import { displayChannelLabel } from '../../lib/displayLabel';
import { PinIcon, AlertTriangleIcon, HashIcon, MessageSquareIcon } from '../icons';
import { DotMenu, type MenuItem } from '../menu/DotMenu';
import { copyToClipboardSafe, openSafeExternal, safeMmOrigin } from '../menu/menuActions';
import { RowNotifyToggles } from './RowNotifyToggles';
import { useRowNotify } from './useRowNotify';

export type BrowserRow =
  | { kind: 'group-header'; key: string; title: string }
  | { kind: 'channel'; key: string; channel: ChannelSummary; isDm: boolean }
  | { kind: 'topic'; key: string; topic: ThreadSummary };

type ChannelSidebarBridge = {
  toggleFavorite?: (p: { channelId: string; teamId?: string; favorite: boolean }) => Promise<{ ok?: boolean; cancelled?: boolean }>;
  moveChannelCategory?: (p: { channelId: string; teamId?: string; categoryId?: string; displayName?: string }) => Promise<{ ok?: boolean; cancelled?: boolean }>;
};

export interface ChannelMenuExtra {
  isFavorite?: boolean;
  categories?: ChannelCategory[];
  onReload?: () => void;
  onRequestNewCategory?: () => void;
}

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
    for (const channel of sortChannelsAlphabetically(grp.list)) rows.push({ kind: 'channel', key: `ch-${channel.id}`, channel, isDm: grp.isDm });
  }
  return rows;
}

export const ChannelGroupHeader = memo(function ChannelGroupHeader({ title }: { title: string }) {
  return <p className="channel-section-title">{title}</p>;
});

async function toggleChannelFavorite(channel: ChannelSummary, nextFav: boolean, onReload?: () => void, onNotice?: (msg: string) => void) {
  try {
    const bridge = typeof window !== 'undefined' ? (window as unknown as { mostiq?: ChannelSidebarBridge }).mostiq : undefined;
    if (bridge !== undefined && !bridge?.toggleFavorite) {
      onNotice?.('Мост подтверждения недоступен');
      return;
    }
    const res = bridge?.toggleFavorite
      ? await bridge.toggleFavorite({ channelId: channel.id, teamId: channel.team_id, favorite: nextFav })
      : await apiFetch<{ ok?: boolean; cancelled?: boolean }>(`/channels/${encodeURIComponent(channel.id)}/favorite`, {
        method: 'POST', body: { team_id: channel.team_id, favorite: nextFav },
      });
    if (res?.cancelled) return;
    if (res?.ok === false) { onNotice?.('Не удалось обновить избранное'); return; }
    onReload?.();
    onNotice?.(nextFav ? 'Добавлено в избранное' : 'Убрано из избранного');
  } catch { onNotice?.('Не удалось обновить избранное'); }
}

export async function moveDmChannelCategory(
  channel: ChannelSummary, target: { categoryId?: string; displayName?: string },
  onReload?: () => void, onNotice?: (msg: string) => void,
) {
  try {
    const bridge = typeof window !== 'undefined' ? (window as unknown as { mostiq?: ChannelSidebarBridge }).mostiq : undefined;
    if (bridge !== undefined && !bridge?.moveChannelCategory) {
      onNotice?.('Мост подтверждения недоступен');
      return;
    }
    const res = bridge?.moveChannelCategory
      ? await bridge.moveChannelCategory({ channelId: channel.id, teamId: channel.team_id, ...target })
      : await apiFetch<{ ok?: boolean; cancelled?: boolean }>(`/channels/${encodeURIComponent(channel.id)}/category`, {
        method: 'POST',
        body: {
          team_id: channel.team_id,
          ...(target.categoryId ? { category_id: target.categoryId } : {}),
          ...(target.displayName ? { display_name: target.displayName, new_category_name: target.displayName } : {}),
        },
      });
    if (res?.cancelled) return;
    if (res?.ok === false) { onNotice?.('Не удалось переместить диалог'); return; }
    onReload?.();
    onNotice?.('Диалог перемещён');
  } catch { onNotice?.('Не удалось переместить диалог'); }
}

export function NewCategoryDialog({ open, onClose, onSubmit }: { open: boolean; onClose: () => void; onSubmit: (name: string) => void }) {
  const [name, setName] = useState('');
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const prevFocus = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) prevFocus.focus();
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    setName('');
    onClose();
    onSubmit(clean);
  };
  return createPortal(
    <div className="profile-modal-backdrop" data-testid="new-category-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="new-category-title" data-testid="new-category-modal">
        <div className="profile-modal__header">
          <h2 id="new-category-title">Новая категория</h2>
          <button type="button" onClick={onClose} aria-label="Закрыть">×</button>
        </div>
        <form className="profile-modal__form" onSubmit={submit}>
          <label className="field">Название категории<input autoFocus aria-label="Название категории" value={name} onChange={(e) => setName(e.target.value)} placeholder="Важные диалоги" /></label>
          <div className="profile-modal__actions">
            <button type="button" onClick={onClose}>Отмена</button>
            <button type="submit" disabled={!name.trim()}>Создать</button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

export interface ChannelRowProps {
  channel: ChannelSummary;
  isDm: boolean;
  isFavorite?: boolean;
  categories?: ChannelCategory[];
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
  extra?: ChannelMenuExtra,
): MenuItem[] {
  const noMm = channelUrl ? undefined : NO_MM_REASON;
  const isFav = Boolean(extra?.isFavorite ?? (channel as { is_favorite?: boolean }).is_favorite ?? extra?.categories?.some((c) => c.type === 'favorites' && c.channel_ids.includes(channel.id)));
  const isDm = channel.type === 'D' || channel.type === 'G';
  const customCats = (extra?.categories ?? []).filter((c) => !['favorites', 'direct_messages'].includes(c.type) && !['favorites', 'direct_messages'].includes(c.id));
  const moveItems: MenuItem[] = [
    { id: 'move-cat-favorites', label: 'Избранное', onSelect: () => { void moveDmChannelCategory(channel, { categoryId: 'favorites' }, extra?.onReload, onNotice); } },
    ...customCats.map((c) => ({ id: `move-cat-${c.id}`, label: c.display_name, onSelect: () => { void moveDmChannelCategory(channel, { categoryId: c.id }, extra?.onReload, onNotice); } })),
    { id: 'move-cat-direct_messages', label: 'Личные сообщения', onSelect: () => { void moveDmChannelCategory(channel, { categoryId: 'direct_messages' }, extra?.onReload, onNotice); } },
    { kind: 'separator', id: 'sep-move-new' },
    {
      id: 'move-cat-new', label: 'Новая категория',
      onSelect: () => {
        if (extra?.onRequestNewCategory) { extra.onRequestNewCategory(); return; }
        const name = typeof window !== 'undefined' && typeof window.prompt === 'function' ? window.prompt('Название новой категории')?.trim() : '';
        if (name) void moveDmChannelCategory(channel, { displayName: name }, extra?.onReload, onNotice);
      },
    },
  ];
  return [
    { id: 'channel-pin-toggle', testId: 'channel-menu-pin', label: isUiPinned(channel) ? 'Открепить' : 'Закрепить', onSelect: () => {
      void (isUiPinned(channel) ? unpinEntity : pinEntity)('channel', channel.id)
        .then(() => { extra?.onReload?.(); onNotice?.(isUiPinned(channel) ? 'Канал откреплён' : 'Канал закреплён'); })
        .catch(() => onNotice?.('Не удалось изменить закрепление канала'));
    } },
    { id: 'channel-favorite-toggle' , checked: isFav, label: isFav ? 'Убрать из избранного' : 'В избранное', onSelect: () => { void toggleChannelFavorite(channel, !isFav, extra?.onReload, onNotice); } },
    ...(isDm ? [{ id: 'channel-move-category', label: 'Переместить в...', children: moveItems }] : []),
    { id: 'channel-notify-toggle', checked: notifyEnabled, label: notifyEnabled ? 'Уведомления канала: выключить' : 'Уведомления канала: включить', onSelect: () => onToggle(!notifyEnabled) },
    { kind: 'separator', id: 'sep-channel-links' },
    { id: 'copy-channel-link', label: 'Копировать ссылку канала', disabled: !channelUrl, reason: noMm, onSelect: () => { void copyToClipboardSafe(channelUrl).then((ok) => onNotice?.(ok ? 'Ссылка канала скопирована' : 'Не удалось скопировать ссылку')); } },
    { id: 'open-channel-mm', label: 'Открыть канал в MM', disabled: !channelUrl, reason: noMm, onSelect: () => { void openSafeExternal(channelUrl).then((ok) => { if (!ok) onNotice?.('Мост открытия ссылок недоступен'); }); } },
    { kind: 'separator', id: 'sep-channel-tech' },
    { id: 'copy-channel-id', label: 'Скопировать ID канала', onSelect: () => { void copyToClipboardSafe(channel.id).then((ok) => onNotice?.(ok ? 'ID канала скопирован' : 'Не удалось скопировать ID')); } },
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
  channel, isDm, isFavorite, categories, onSelect, rightActionSlot, mmUrl = '', onToggleNotify, onReload, onNotice, onShowTechDetails,
}: ChannelRowProps) {
  const [localNotify, setLocalNotify] = useState<{ id: string; base: number | undefined; enabled: boolean } | null>(null);
  const [newCatOpen, setNewCatOpen] = useState(false);
  const notifyEnabled = localNotify && localNotify.id === channel.id && localNotify.base === channel.notify_enabled ? localNotify.enabled : channel.notify_enabled !== 0;
  const name = formatChannelName(channel);
  const label = `Канал ${name}, топиков: ${channel.threads_count}`;
  const rowKey = `ch-${channel.id}`;
  const channelUrl = useMemo(() => buildSafeChannelUrl(mmUrl, channel), [mmUrl, channel]);
  const handleRequestNewCategory = useCallback(() => setNewCatOpen(true), []);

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
    () => buildChannelMenuItems(channel, notifyEnabled, channelUrl, handleToggleNotify, onNotice, onShowTechDetails, { isFavorite, categories, onReload, onRequestNewCategory: handleRequestNewCategory }),
    [channel, notifyEnabled, channelUrl, handleToggleNotify, onNotice, onShowTechDetails, isFavorite, categories, onReload, handleRequestNewCategory],
  );

  return (
    <div className="rail-row rail-row-grid channel-item" data-row-key={rowKey}>
      <button type="button" data-testid={`channel-item-${channel.id}`} className="rail-row__open channel-item__open" title={label} aria-label={label} onClick={() => onSelect(channel)}>
        <span className="channel-item__icon" aria-hidden="true">{isDm ? <MessageSquareIcon size={14} aria-hidden /> : <HashIcon size={14} aria-hidden />}</span>
        {isUiPinned(channel) && <span className="row-pin-indicator" data-testid="channel-pin-badge" title="Закреплено"><PinIcon size={12} aria-hidden /></span>}
        <span className="channel-item__name thread-title">{name}</span>
        {channel.is_alert ? <span className="alert-badge" title="Alert-канал" aria-hidden="true"><AlertTriangleIcon size={12} aria-hidden /></span> : null}
        <span className="channel-count tabular-nums">{channel.threads_count}</span>
      </button>
      <div className="rail-row__actions">
        <RowNotifyToggles rowKey={rowKey} notifyEnabled={rowNotify.notifyEnabled} soundEnabled={rowNotify.soundEnabled} onToggleNotify={rowNotify.toggleNotify} onToggleSound={rowNotify.toggleSound} />
        {rightActionSlot ?? <DotMenu items={menuItems} label={`Меню канала ${name}`} rowKey={rowKey} testId={`channel-dot-menu-${channel.id}`} menuTestId={`channel-dot-menu-surface-${channel.id}`} />}
      </div>
      <NewCategoryDialog open={newCatOpen} onClose={() => setNewCatOpen(false)} onSubmit={(displayName) => { void moveDmChannelCategory(channel, { displayName }, onReload, onNotice); }} />
    </div>
  );
});

export { TopicRowItem, type TopicRowProps } from './TopicRow';
