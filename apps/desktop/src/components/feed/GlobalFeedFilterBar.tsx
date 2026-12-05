import { useEffect, useMemo, useRef, useState } from 'react';
import type { GlobalFeedFilters } from '../../api/feed';
import type { ChannelSummary, DirectoryUser } from '../../api/types';

interface Props {
  filters: GlobalFeedFilters;
  channels?: ChannelSummary[];
  users?: DirectoryUser[];
  onAddChannel: (id: string) => void;
  onRemoveChannel: (id: string) => void;
  onAddUser: (id: string) => void;
  onRemoveUser: (id: string) => void;
  onClear: () => void;
}

const SECTION_LIMIT = 20;

function formatChannelLabel(channel: ChannelSummary): string {
  const title = channel.display_name || channel.name;
  return channel.type === 'D' ? `ЛС · ${title}` : `#${title}`;
}

function formatUserLabel(user: DirectoryUser): string {
  return [user.last_name, user.first_name].filter(Boolean).join(' ') || user.display_name || user.username;
}

export function GlobalFeedFilterBar({
  filters,
  channels = [],
  users = [],
  onAddChannel,
  onRemoveChannel,
  onAddUser,
  onRemoveUser,
  onClear,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        setQuery('');
      }
    };
    const onOutside = (event: Event) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onOutside);
    document.addEventListener('mousedown', onOutside);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onOutside);
      document.removeEventListener('mousedown', onOutside);
    };
  }, [open]);

  const channelMap = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  const { matchedChannels, matchedUsers } = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ru-RU');
    const selectedChannels = new Set(filters.channel_ids);
    const selectedUsers = new Set(filters.user_ids);
    const ch = channels
      .filter((c) => !selectedChannels.has(c.id))
      .filter((c) => !needle || [c.display_name, c.name].some((v) => v?.toLocaleLowerCase('ru-RU').includes(needle)))
      .slice(0, SECTION_LIMIT);
    const us = users
      .filter((u) => !selectedUsers.has(u.id))
      .filter((u) => !needle || [u.last_name, u.first_name, u.display_name, u.username].some((v) => v?.toLocaleLowerCase('ru-RU').includes(needle)))
      .slice(0, SECTION_LIMIT);
    return { matchedChannels: ch, matchedUsers: us };
  }, [channels, users, filters.channel_ids, filters.user_ids, query]);

  const hasFilters = filters.channel_ids.length > 0 || filters.user_ids.length > 0;
  const pick = (apply: (id: string) => void, id: string) => {
    apply(id);
    setOpen(false);
    setQuery('');
  };

  return (
    <div className="global-feed-filter-bar" ref={rootRef}>
      <div className="global-feed-filter-anchor">
        <button
          type="button"
          className="global-feed-add-btn"
          data-testid="global-feed-add-filter"
          aria-expanded={open}
          aria-haspopup="dialog"
          onClick={() => { setOpen((prev) => !prev); if (open) setQuery(''); }}
        >
          + Канал / автор
        </button>
        {open && (
          <div className="global-feed-filter-popover" role="dialog" aria-label="Фильтр по каналам и авторам">
            <input
              ref={inputRef}
              type="search"
              className="global-feed-filter-input"
              data-testid="global-feed-filter-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Канал или фамилия…"
              aria-label="Поиск канала или автора"
            />
            <div className="global-feed-filter-results">
              {matchedChannels.length > 0 && (
                <div className="global-feed-filter-section">
                  <div className="global-feed-filter-heading">Каналы</div>
                  {matchedChannels.map((c) => (
                    <button key={c.id} type="button" className="global-feed-filter-option" onClick={() => pick(onAddChannel, c.id)}>
                      <span>{formatChannelLabel(c)}</span>
                    </button>
                  ))}
                </div>
              )}
              {matchedUsers.length > 0 && (
                <div className="global-feed-filter-section">
                  <div className="global-feed-filter-heading">Авторы</div>
                  {matchedUsers.map((u) => {
                    const label = formatUserLabel(u);
                    return (
                      <button key={u.id} type="button" className="global-feed-filter-option" onClick={() => pick(onAddUser, u.id)}>
                        <span>{label}</span>
                        {u.username && label !== u.username && <span className="global-feed-filter-meta">@{u.username}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
              {matchedChannels.length === 0 && matchedUsers.length === 0 && (
                <p className="global-feed-filter-empty">Ничего не найдено</p>
              )}
            </div>
          </div>
        )}
      </div>
      {filters.channel_ids.map((id) => {
        const ch = channelMap.get(id);
        const label = ch ? formatChannelLabel(ch) : `#${id}`;
        return (
          <button
            key={`ch-${id}`}
            type="button"
            className="global-feed-chip"
            data-testid={`global-feed-chip-channel-${id}`}
            aria-label={`Удалить фильтр канала ${label}`}
            onClick={() => onRemoveChannel(id)}
          >
            <span>{label}</span>
            <span className="global-feed-chip__remove" aria-hidden="true">×</span>
          </button>
        );
      })}
      {filters.user_ids.map((id) => {
        const u = userMap.get(id);
        const label = u ? formatUserLabel(u) : id;
        return (
          <button
            key={`user-${id}`}
            type="button"
            className="global-feed-chip"
            data-testid={`global-feed-chip-user-${id}`}
            aria-label={`Удалить фильтр автора ${label}`}
            onClick={() => onRemoveUser(id)}
          >
            <span>{label}</span>
            <span className="global-feed-chip__remove" aria-hidden="true">×</span>
          </button>
        );
      })}
      {hasFilters && (
        <button type="button" className="global-feed-clear-btn" data-testid="global-feed-clear-filters" onClick={onClear}>
          Очистить
        </button>
      )}
    </div>
  );
}
