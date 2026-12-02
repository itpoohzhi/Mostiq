// AD-005 (REQ-05): локальный кэш справочника пользователей (M-MOD-I4 — без module-level mutable).
// Только GET /api/v1/users и GET /api/v1/users/resolve через api/users.ts (loopback), 0 вызовов к MM.
// Сбой загрузки не роняет фид: users остаётся [], @упоминания деградируют в обычный текст.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchUsersDirectory, resolveMentionUsers } from '../api/users';
import type { DirectoryUser } from '../api/types';
import { buildMentionIndex, foldMentionKey, type MentionIndex } from '../lib/mentionFormat';

export interface UsersDirectory {
  /** Полный локальный справочник (без усечения 2000) + догруженные resolve-кандидаты. */
  users: DirectoryUser[];
  /** Мемоизированный case-fold индекс для tokenizeMentionsWithIndex. */
  index: MentionIndex;
  loading: boolean;
  /** Повторная загрузка справочника (например, после core.ready). */
  reload: () => void;
  /** Lookup по username/display_name в кэше; при промахе — локальный GET /users/resolve. */
  resolve: (q: string) => Promise<DirectoryUser[]>;
}

export interface UseUsersDirectoryOptions {
  /** Загружать только когда core готов (по умолчанию true). */
  enabled?: boolean;
  /** Меняется при готовности/пересинхронизации core — триггер перезагрузки. */
  reloadKey?: number;
}

/** Слияние по id без мутаций входных массивов (порядок base сохраняется). */
export function mergeDirectoryUsers(
  base: readonly DirectoryUser[],
  extra: readonly DirectoryUser[],
): DirectoryUser[] {
  const seen = new Set<string>();
  const out: DirectoryUser[] = [];
  for (const user of [...base, ...extra]) {
    if (!user?.id || seen.has(user.id)) continue;
    seen.add(user.id);
    out.push(user);
  }
  return out;
}

function cacheLookup(users: readonly DirectoryUser[], q: string): DirectoryUser[] {
  const folded = foldMentionKey(q.replace(/^@+/, ''));
  if (!folded) return [];
  const index = buildMentionIndex(users);
  const exact = index.usernames.get(folded);
  if (exact) return [exact];
  return index.names.get(folded) ?? [];
}

function useDirectoryLoad(
  enabled: boolean,
  reloadKey: number,
  setUsers: (users: DirectoryUser[]) => void,
  setLoading: (loading: boolean) => void,
): () => void {
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const ctrl = new AbortController();
    setLoading(true);
    fetchUsersDirectory({ signal: ctrl.signal })
      .then((users) => {
        if (ctrl.signal.aborted) return;
        setUsers(users);
        setLoading(false);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [enabled, reloadKey, nonce, setUsers, setLoading]);
  return useCallback(() => setNonce((n) => n + 1), []);
}

/** Хук локального справочника: полный GET /users + fallback GET /users/resolve (0 MM calls). */
export function useUsersDirectory(options: UseUsersDirectoryOptions = {}): UsersDirectory {
  const { enabled = true, reloadKey = 0 } = options;
  const [users, setUsers] = useState<DirectoryUser[]>([]);
  const [loading, setLoading] = useState(false);
  const usersRef = useRef<DirectoryUser[]>(users);
  usersRef.current = users;
  const pendingRef = useRef(new Map<string, Promise<DirectoryUser[]>>());

  const mergeExtra = useCallback((extra: DirectoryUser[]) => {
    setUsers((prev) => {
      const merged = mergeDirectoryUsers(prev, extra);
      return merged.length === prev.length ? prev : merged;
    });
  }, []);

  const reload = useDirectoryLoad(enabled, reloadKey, setUsers, setLoading);

  const resolve = useCallback(async (q: string): Promise<DirectoryUser[]> => {
    const token = q.trim().replace(/^@+/, '');
    if (!token) return [];
    const cached = cacheLookup(usersRef.current, token);
    if (cached.length > 0) return cached;
    const key = foldMentionKey(token);
    const inflight = pendingRef.current.get(key);
    if (inflight) return inflight;
    const task = resolveMentionUsers(token)
      .then((found) => { mergeExtra(found); return found; })
      .catch(() => [] as DirectoryUser[])
      .finally(() => { pendingRef.current.delete(key); });
    pendingRef.current.set(key, task);
    return task;
  }, [mergeExtra]);

  const index = useMemo(() => buildMentionIndex(users), [users]);
  return { users, index, loading, reload, resolve };
}

export default useUsersDirectory;
