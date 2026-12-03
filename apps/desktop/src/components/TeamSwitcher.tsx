import { useRef } from 'react';
import { useMenuKeyboard } from '../hooks/useMenuKeyboard';
import { useTeams } from '../hooks/useTeams';
import { GlobeIcon } from './iconsExtra';
import { ChevronIcon } from './icons';

/** Выпадающее меню выбора пространства Mattermost в TopBar (без <button> внутри header). */
export function TeamSwitcher({ coreReady = true, reloadKey = 0 }: { coreReady?: boolean; reloadKey?: number }) {
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const summaryRef = useRef<HTMLElement | null>(null);
  const { teams, activeTeamId, selectTeam } = useTeams(coreReady, reloadKey);
  const { onToggle, onMenuKeyDown } = useMenuKeyboard(detailsRef, summaryRef);

  const activeTeam = activeTeamId ? teams.find((t) => t.id === activeTeamId) ?? null : null;
  const totalUnread = teams.reduce((sum, t) => sum + Number(t.unread_count ?? 0), 0);
  const activeUnread = activeTeam ? Number(activeTeam.unread_count ?? 0) : totalUnread;
  const activeLabel = activeTeam ? activeTeam.display_name : 'Все пространства';
  const activeMonogram = activeTeam
    ? (activeTeam.icon_monogram || activeTeam.display_name.slice(0, 2)).toUpperCase()
    : '';

  const choose = (teamId: string) => {
    selectTeam(teamId);
    if (detailsRef.current) detailsRef.current.open = false;
    summaryRef.current?.focus();
  };

  return (
    <details
      ref={detailsRef}
      className="topbar-team-details"
      data-testid="team-switcher"
      onToggle={onToggle}
    >
      <summary
        ref={summaryRef}
        className="topbar-team-summary"
        data-testid="team-switcher-summary"
        aria-haspopup="menu"
        title={`Пространство: ${activeLabel}`}
      >
        {activeTeam ? (
          <span className="topbar-team-monogram" aria-hidden="true">{activeMonogram}</span>
        ) : (
          <GlobeIcon size={13} aria-hidden />
        )}
        <span className="topbar-team-name" data-testid="team-switcher-active-name">{activeLabel}</span>
        {activeUnread > 0 && (
          <span className="topbar-team-badge tabular-nums" data-testid="team-switcher-unread">{activeUnread}</span>
        )}
        <ChevronIcon size={12} aria-hidden />
      </summary>
      <div
        className="topbar-team-menu"
        role="menu"
        aria-label="Рабочие пространства Mattermost"
        data-testid="team-switcher-menu"
        onKeyDown={onMenuKeyDown}
      >
        <div
          role="menuitemradio"
          aria-checked={!activeTeamId}
          tabIndex={!activeTeamId ? 0 : -1}
          className="topbar-team-option"
          data-testid="team-option-all"
          onClick={() => choose('')}
        >
          <GlobeIcon size={14} aria-hidden />
          <span className="topbar-team-option__label">Все пространства</span>
          {totalUnread > 0 && <span className="topbar-team-badge tabular-nums">{totalUnread}</span>}
        </div>
        {teams.map((team) => {
          const mono = (team.icon_monogram || team.display_name.slice(0, 2)).toUpperCase();
          const checked = activeTeamId === team.id;
          return (
            <div
              key={team.id}
              role="menuitemradio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              className="topbar-team-option"
              data-testid={`team-option-${team.id}`}
              onClick={() => choose(team.id)}
            >
              <span className="topbar-team-monogram" aria-hidden="true">{mono}</span>
              <span className="topbar-team-option__label">{team.display_name}</span>
              {Number(team.unread_count ?? 0) > 0 && (
                <span className="topbar-team-badge tabular-nums">{team.unread_count}</span>
              )}
            </div>
          );
        })}
      </div>
    </details>
  );
}
