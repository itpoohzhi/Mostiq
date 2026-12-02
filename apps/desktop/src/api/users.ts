import { apiFetch } from './client';
import type { DirectoryUser } from './types';

// Строго Read-Only клиент локального справочника пользователей mostiq-core:
// только GET /api/v1/users и GET /api/v1/users/resolve (loopback), 0 вызовов к MM.

function str(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeUser(value: Record<string, unknown>): DirectoryUser | null {
  const id = str(value.id ?? value.user_id);
  if (!id) return null;
  return {
    id,
    username: str(value.username) ?? '',
    display_name: str(value.display_name),
    first_name: str(value.first_name),
    last_name: str(value.last_name),
    nickname: str(value.nickname),
    dm_channel_id: str(value.dm_channel_id) ?? null,
  };
}

function normalizeUsers(payload: unknown): DirectoryUser[] {
  const record = (payload ?? {}) as Record<string, unknown>;
  const raw = Array.isArray(payload)
    ? payload
    : Array.isArray(record.users)
      ? record.users
      : Array.isArray(record.items)
        ? record.items
        : [];
  const users: DirectoryUser[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const user = normalizeUser(item as Record<string, unknown>);
    if (user && !seen.has(user.id)) {
      seen.add(user.id);
      users.push(user);
    }
  }
  return users;
}

/** Полный локальный справочник без усечения 2000; limit применяется только явно. */
export async function fetchUsersDirectory(
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<DirectoryUser[]> {
  const params = new URLSearchParams();
  if (options.limit != null && options.limit > 0) {
    params.set('limit', String(Math.floor(options.limit)));
  }
  const query = params.toString();
  const raw = await apiFetch<unknown>(`/users${query ? `?${query}` : ''}`, {
    signal: options.signal,
  });
  return normalizeUsers(raw);
}

/** Локальный Unicode case-fold lookup при промахе кэша (GET /users/resolve, 0 MM calls). */
export async function resolveMentionUsers(
  q: string,
  options: { limit?: number; signal?: AbortSignal } = {},
): Promise<DirectoryUser[]> {
  const token = q.trim().replace(/^@+/, '');
  if (!token) return [];
  const params = new URLSearchParams({ q: token });
  if (options.limit != null && options.limit > 0) {
    params.set('limit', String(Math.floor(options.limit)));
  }
  const raw = await apiFetch<unknown>(`/users/resolve?${params.toString()}`, {
    signal: options.signal,
  });
  return normalizeUsers(raw);
}
