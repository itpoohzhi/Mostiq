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
  onAddExcludeChannel?: (id: string) => void; onRemoveExcludeChannel?: (id: string) => void;
  onAddExcludeUser?: (id: string) => void; onRemoveExcludeUser?: (id: string) => void;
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
  onClear, onAddExcludeChannel, onRemoveExcludeChannel, onAddExcludeUser, onRemoveExcludeUser,
}: Props) {
  const [mode, setMode] = useState<'include' | 'exclude'>('include');
  const excludedChannels = filters.exclude_channel_ids ?? [];
  const excludedUsers = filters.exclude_user_ids ?? [];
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
        rootRef.current?.querySelector<HTMLButtonElement>(`.global-feed-add-btn[data-mode=${mode}]`)?.focus();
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
  }, [open, mode]);

  const channelMap = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const userMap = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);

  const { matchedChannels, matchedUsers } = useMemo(() => {
    const needle = query.replace(/^[+−-]/, '').trim().toLocaleLowerCase('ru-RU');
    const ch = channels
      .filter((c) => !needle || [c.display_name, c.name].some((v) => v?.toLocaleLowerCase('ru-RU').includes(needle)))
      .slice(0, SECTION_LIMIT);
    const us = users
      .filter((u) => !needle || [u.last_name, u.first_name, u.display_name, u.username].some((v) => v?.toLocaleLowerCase('ru-RU').includes(needle)))
      .slice(0, SECTION_LIMIT);
    return { matchedChannels: ch, matchedUsers: us };
  }, [channels, users, filters.channel_ids, filters.user_ids, query]);

  const hasFilters = filters.channel_ids.length + filters.user_ids.length + excludedChannels.length + excludedUsers.length > 0;
  const pick = (apply: (id: string) => void, id: string) => {
    apply(id);
  };

  return (
    <div className="global-feed-filter-bar" data-testid="global-feed-filter-bar" ref={rootRef}>
      <div className="global-feed-filter-anchor">
        {(['include', 'exclude'] as const).map((value) => (
          <button key={value} type="button" className="global-feed-add-btn" data-mode={value}
            data-testid={value === 'include' ? 'global-feed-filter-add' : 'global-feed-filter-exclude'}
            aria-expanded={open && mode === value} aria-haspopup="dialog"
            onClick={() => { setMode(value); setQuery(''); setOpen(true); inputRef.current?.focus(); }}>
            {value === 'include' ? '+ Показывать' : '− Исключить'}
          </button>
        ))}
        {open && (
          <div className="global-feed-filter-popover" role="dialog" aria-label="Фильтр по каналам и авторам">
            <div className="global-feed-filter-mode" role="radiogroup" aria-label="Режим фильтра">
              {(['include', 'exclude'] as const).map((value) => <button key={value} type="button" role="radio" aria-checked={mode === value} data-mode={value} data-testid={`global-feed-mode-${value}`} onClick={() => setMode(value)}>{value === 'include' ? 'Показывать (+)' : 'Исключить (−)'}</button>)}
            </div>
            <input
              ref={inputRef}
              type="search"
              className="global-feed-filter-input"
              data-testid="global-feed-filter-input"
              value={query}
              onChange={(e) => { setQuery(e.target.value); if (/^[−-]/.test(e.target.value)) setMode('exclude'); else if (/^\+/.test(e.target.value)) setMode('include'); }}
              placeholder="Канал или фамилия…"
              aria-label="Поиск канала или автора"
            />
            <div className="global-feed-filter-results">
              {matchedChannels.length > 0 && (
                <div className="global-feed-filter-section">
                  <div className="global-feed-filter-heading">Каналы</div>
                  {matchedChannels.map((c) => (
                    <button key={c.id} type="button" className="global-feed-filter-option" aria-pressed={(mode === 'exclude' ? excludedChannels : filters.channel_ids).includes(c.id)} onClick={() => pick(mode === 'exclude' ? (excludedChannels.includes(c.id) ? onRemoveExcludeChannel : onAddExcludeChannel) ?? (() => {}) : filters.channel_ids.includes(c.id) ? onRemoveChannel : onAddChannel, c.id)}>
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
                      <button key={u.id} type="button" className="global-feed-filter-option" aria-pressed={(mode === 'exclude' ? excludedUsers : filters.user_ids).includes(u.id)} onClick={() => pick(mode === 'exclude' ? (excludedUsers.includes(u.id) ? onRemoveExcludeUser : onAddExcludeUser) ?? (() => {}) : filters.user_ids.includes(u.id) ? onRemoveUser : onAddUser, u.id)}>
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
      {/* Единственная кнопка сброса: всегда в DOM в левой группе, неактивна без фильтров. */}
      <button type="button" className="global-feed-clear-btn" data-testid="global-feed-clear-filters" data-reset-btn="true"
        disabled={!hasFilters} title={hasFilters ? 'Сбросить все фильтры' : 'Нет активных фильтров'} onClick={onClear}>
        Сбросить
      </button>
      {filters.channel_ids.map((id) => {
        const ch = channelMap.get(id);
        const label = ch ? formatChannelLabel(ch) : `#${id}`;
        return (
          <button
            key={`ch-${id}`}
            type="button"
            className="global-feed-chip" data-mode="include"
            data-testid={`global-feed-chip-channel-${id}`}
            aria-label={`Показывать: ${label}. Удалить фильтр канала`}
            onClick={() => onRemoveChannel(id)}
          >
            <span>+ {label}</span>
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
            className="global-feed-chip" data-mode="include"
            data-testid={`global-feed-chip-user-${id}`}
            aria-label={`Показывать: ${label}. Удалить фильтр автора`}
            onClick={() => onRemoveUser(id)}
          >
            <span>+ {label}</span>
            <span className="global-feed-chip__remove" aria-hidden="true">×</span>
          </button>
        );
      })}
      {(['channel', 'user'] as const).flatMap((kind) => (kind === 'channel' ? excludedChannels : excludedUsers).map((id) => {
        const label = kind === 'channel' ? (channelMap.has(id) ? formatChannelLabel(channelMap.get(id)!) : `#${id}`) : (userMap.has(id) ? formatUserLabel(userMap.get(id)!) : id);
        return <button key={`exclude-${kind}-${id}`} type="button" className="global-feed-chip" data-mode="exclude" data-testid={`global-feed-chip-exclude-${kind}-${id}`} aria-label={`Исключено: ${label}. Удалить фильтр`} onClick={() => (kind === 'channel' ? onRemoveExcludeChannel : onRemoveExcludeUser)?.(id)}><span>− {label}</span><span className="global-feed-chip__remove" aria-hidden="true">×</span></button>;
      }))}
    </div>
  );
}
