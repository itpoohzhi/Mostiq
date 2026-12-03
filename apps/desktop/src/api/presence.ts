import type { PresenceStatus, UserPresenceDto } from './types-presence';

type PresenceBridge = {
  setMyStatus?: (status: PresenceStatus) => Promise<
    UserPresenceDto | { ok?: boolean; cancelled?: boolean; error_code?: string; status?: PresenceStatus }
  >;
};

// Лимит Mattermost /api/v4/users/status/ids на один батч (200 ID) — защищает URL query от разрастания.
const MAX_PRESENCE_BATCH = 200;
const VALID_STATUSES = new Set<PresenceStatus>(['online', 'away', 'dnd', 'offline']);

export async function fetchPresenceBatch(userIds: string[]): Promise<Record<string, UserPresenceDto>> {
  const ids = [...new Set(userIds.filter(Boolean))].slice(0, MAX_PRESENCE_BATCH);
  if (ids.length === 0) return {};
  const query = new URLSearchParams({ userIds: ids.join(',') });
  const response = await fetch(`/api/presence?${query}`, { method: 'GET' });
  if (!response.ok) throw new Error(`Presence ${response.status}: ${await response.text()}`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Presence response has invalid shape');
  }
  const out: Record<string, UserPresenceDto> = {};
  for (const [id, entry] of Object.entries(payload as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rawStatus = (entry as { status?: unknown }).status;
    if (typeof rawStatus !== 'string' || !VALID_STATUSES.has(rawStatus as PresenceStatus)) continue;
    const customStatus = (entry as { customStatus?: unknown }).customStatus;
    out[id] = customStatus && typeof customStatus === 'object'
      ? { status: rawStatus as PresenceStatus, customStatus: customStatus as UserPresenceDto['customStatus'] }
      : { status: rawStatus as PresenceStatus };
  }
  return out;
}

export async function updateMyPresence(status: PresenceStatus): Promise<UserPresenceDto> {
  const bridge = typeof window === 'undefined'
    ? undefined
    : (window as Window & { mostiq?: PresenceBridge }).mostiq;
  if (!bridge?.setMyStatus) throw new Error('Presence IPC unavailable');
  const result = await bridge.setMyStatus(status);
  if ('cancelled' in result && result.cancelled) throw new Error('Presence update cancelled');
  if ('ok' in result && result.ok === false) {
    throw new Error(result.error_code ?? 'Presence update failed');
  }
  if (!result.status) throw new Error('Presence IPC returned no status');
  return 'customStatus' in result
    ? { status: result.status, customStatus: result.customStatus }
    : { status: result.status };
}

export function getAvatarUrl(userId: string): string {
  return `/api/users/${encodeURIComponent(userId)}/avatar`;
}
