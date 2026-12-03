import { useEffect, useSyncExternalStore } from 'react';
import { fetchTeams } from '../api/teams';
import {
  getActiveTeamIdSnapshot,
  getKnownTeamsSnapshot,
  reconcileActiveTeams,
  setActiveTeamId,
  subscribeActiveTeam,
  type WorkspaceTeamSummary,
} from '../lib/activeTeam';

export interface UseTeamsResult {
  teams: readonly WorkspaceTeamSummary[];
  activeTeamId: string;
  selectTeam: (teamId: string) => void;
}

/** Синхронизирует список рабочих пространств Mattermost (GET /api/v1/teams) с activeTeam store. */
export function useTeams(coreReady = true, reloadKey = 0): UseTeamsResult {
  const activeTeamId = useSyncExternalStore(subscribeActiveTeam, getActiveTeamIdSnapshot, () => '');
  const teams = useSyncExternalStore(subscribeActiveTeam, getKnownTeamsSnapshot, () => []);

  useEffect(() => {
    if (!coreReady) return;
    const ctrl = new AbortController();
    void fetchTeams(ctrl.signal)
      .then((list) => { if (!ctrl.signal.aborted) reconcileActiveTeams(list); })
      .catch(() => {});
    return () => ctrl.abort();
  }, [coreReady, reloadKey]);

  return { teams, activeTeamId, selectTeam: setActiveTeamId };
}
