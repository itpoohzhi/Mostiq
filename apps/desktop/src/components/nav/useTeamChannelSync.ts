import { useCallback, useEffect, useRef, useState } from 'react';
import { syncTeamChannels } from '../../api/teams';
import type { ChannelSyncState } from './channelSyncState';

interface UseTeamChannelSyncOptions {
  activeTeamId: string;
  state: ChannelSyncState;
  onReloadChannels: () => void;
}

export function useTeamChannelSync({
  activeTeamId,
  state,
  onReloadChannels,
}: UseTeamChannelSyncOptions) {
  const activeTeamRef = useRef(activeTeamId);
  activeTeamRef.current = activeTeamId;
  const inFlightTeamRef = useRef<string | null>(null);
  const pendingSyncRef = useRef<{ teamId: string; force: boolean } | null>(null);
  const completedTeamsRef = useRef(new Set<string>());
  const [completedTeams, setCompletedTeams] = useState(new Set<string>());
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncMeta, setSyncMeta] = useState<{ truncated: boolean; total?: number }>({ truncated: false });
  const reloadRef = useRef(onReloadChannels);
  reloadRef.current = onReloadChannels;

  const runSync = useCallback(async function runSync(targetTeam: string, manual: boolean): Promise<void> {
    if (!targetTeam) return;
    if (inFlightTeamRef.current !== null) {
      if (targetTeam !== inFlightTeamRef.current) {
        const prev = pendingSyncRef.current;
        const force = manual || Boolean(prev && prev.teamId === targetTeam && prev.force);
        pendingSyncRef.current = { teamId: targetTeam, force };
        if (manual && targetTeam === activeTeamRef.current) setSyncing(true);
      }
      return;
    }
    inFlightTeamRef.current = targetTeam;
    if (activeTeamRef.current === targetTeam) {
      setSyncing(true);
      setSyncError(null);
      setSyncMeta({ truncated: false });
    }
    try {
      const result = await syncTeamChannels(targetTeam);
      if (!result.ok) throw new Error(result.error || 'Синхронизация каналов не выполнена');
      if (!result.truncated) {
        const next = new Set(completedTeamsRef.current).add(targetTeam);
        completedTeamsRef.current = next;
        setCompletedTeams(next);
      }
      if (activeTeamRef.current === targetTeam) {
        const total = typeof result.channels_synced === 'number' ? result.channels_synced : undefined;
        setSyncMeta({ truncated: Boolean(result.truncated), ...(total == null ? {} : { total }) });
      }
      reloadRef.current();
    } catch (error) {
      if (activeTeamRef.current === targetTeam) {
        setSyncError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      inFlightTeamRef.current = null;
      const queued = pendingSyncRef.current;
      pendingSyncRef.current = null;
      const handoff = Boolean(
        queued
        && queued.teamId === activeTeamRef.current
        && (queued.force || !completedTeamsRef.current.has(queued.teamId)),
      );
      if (activeTeamRef.current === targetTeam && !handoff) setSyncing(false);
      if (handoff && queued) void runSync(queued.teamId, queued.force);
    }
  }, []);

  useEffect(() => {
    setSyncing(
      inFlightTeamRef.current === activeTeamId || pendingSyncRef.current?.teamId === activeTeamId,
    );
    setSyncError(null);
    setSyncMeta({ truncated: false });
    const pending = pendingSyncRef.current;
    if (pending && pending.teamId === activeTeamId) return;
    pendingSyncRef.current = inFlightTeamRef.current
      && inFlightTeamRef.current !== activeTeamId
      && !completedTeamsRef.current.has(activeTeamId) ? { teamId: activeTeamId, force: false } : null;
  }, [activeTeamId]);

  const triggerSync = useCallback(
    (targetTeam?: unknown) => runSync(
      typeof targetTeam === 'string' && targetTeam ? targetTeam : activeTeamRef.current,
      true,
    ),
    [runSync],
  );

  useEffect(() => {
    if (state !== 'dm-only-suspect' || !activeTeamId || completedTeamsRef.current.has(activeTeamId)) return;
    void runSync(activeTeamId, false);
  }, [activeTeamId, state, runSync]);

  return {
    triggerSync,
    syncing,
    syncError,
    truncated: syncMeta.truncated,
    total: syncMeta.total,
    teamSynced: activeTeamId ? completedTeams.has(activeTeamId) : false,
  };
}
