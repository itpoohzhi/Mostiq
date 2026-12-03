// Клиентский API для списка рабочих пространств (GET /api/v1/teams).
import { apiFetch } from './client';
import type { WorkspaceTeamSummary } from '../lib/activeTeam';

export async function fetchTeams(signal?: AbortSignal): Promise<WorkspaceTeamSummary[]> {
  const raw = await apiFetch<unknown>('/teams', { signal });
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const arr = Array.isArray(raw) ? raw : (Array.isArray(rec.teams) ? rec.teams : []);
  return (arr as Record<string, unknown>[])
    .filter((t) => t && typeof t === 'object' && typeof t.id === 'string' && t.id.trim().length > 0)
    .map((t) => ({
      id: String(t.id),
      name: String(t.name ?? ''),
      display_name: String(t.display_name ?? t.name ?? t.id),
      description: t.description ? String(t.description) : undefined,
      icon_kind: t.icon_kind ? String(t.icon_kind) : 'monogram',
      icon_monogram: t.icon_monogram ? String(t.icon_monogram) : undefined,
      channels_count: Number(t.channels_count ?? 0),
      unread_count: Number(t.unread_count ?? 0),
      unread_threads: Number(t.unread_threads ?? 0),
    }));
}

export interface SyncTeamChannelsResult {
  ok: boolean;
  channels_synced?: number;
  truncated?: boolean;
  error?: string;
}

export function syncTeamChannels(teamId: string): Promise<SyncTeamChannelsResult> {
  return apiFetch<SyncTeamChannelsResult>('/mm/sync', {
    method: 'POST',
    body: { team_id: teamId },
  });
}
