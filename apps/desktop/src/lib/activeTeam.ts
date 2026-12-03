// Внешнее хранилище активного пространства Mattermost (useSyncExternalStore + localStorage).
export interface WorkspaceTeamSummary {
  id: string;
  name: string;
  display_name: string;
  description?: string;
  icon_kind?: string;
  icon_monogram?: string;
  channels_count?: number;
  unread_count?: number;
  unread_threads?: number;
}

export const ACTIVE_TEAM_STORAGE_KEY = 'mostiq.activeTeamId';

let currentTeamId = readStoredTeamId();
let knownTeams: WorkspaceTeamSummary[] = [];
const listeners = new Set<() => void>();

function readStoredTeamId(): string {
  try {
    if (typeof window === 'undefined' || typeof window.localStorage?.getItem !== 'function') return '';
    return String(window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

function writeStoredTeamId(id: string): void {
  try {
    if (typeof window !== 'undefined' && typeof window.localStorage?.setItem === 'function') {
      window.localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, id);
    }
  } catch { /* ignore private mode */ }
}

function notify(): void {
  for (const fn of listeners) fn();
}

export function subscribeActiveTeam(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getActiveTeamIdSnapshot(): string {
  return currentTeamId;
}

export function getKnownTeamsSnapshot(): readonly WorkspaceTeamSummary[] {
  return knownTeams;
}

export function setActiveTeamId(teamId: string): void {
  const next = String(teamId || '').trim();
  if (next && knownTeams.length > 0 && !knownTeams.some((t) => t.id === next)) return;
  if (currentTeamId === next) return;
  currentTeamId = next;
  writeStoredTeamId(next);
  notify();
}

export function reconcileActiveTeams(teams: WorkspaceTeamSummary[]): void {
  knownTeams = Array.isArray(teams) ? teams : [];
  if (currentTeamId && knownTeams.length > 0 && !knownTeams.some((t) => t.id === currentTeamId)) {
    currentTeamId = '';
    writeStoredTeamId('');
  }
  notify();
}

export function resetActiveTeamStoreForTests(initialId = ''): void {
  knownTeams = [];
  currentTeamId = String(initialId || '');
  writeStoredTeamId(currentTeamId);
  notify();
}
