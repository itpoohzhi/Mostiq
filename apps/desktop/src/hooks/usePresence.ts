import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchPresenceBatch } from '../api/presence';
import type { UserPresenceDto } from '../api/types-presence';

/** Пакет видимых пользователей; неизвестный статус не подменяется offline. */
export function usePresence(visibleUserIds: readonly string[] = []) {
  const [statuses, setStatuses] = useState<Record<string, UserPresenceDto>>({});
  const pending = useRef(new Set<string>());
  const task = useRef<Promise<void> | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1;
      pending.current.clear();
    };
  }, []);

  const refreshPresence = useCallback((userIds: readonly string[]): Promise<void> => {
    for (const id of userIds) if (id) pending.current.add(id);
    if (pending.current.size === 0) return task.current ?? Promise.resolve();
    if (!task.current) {
      // Микрозадача объединяет обращения одного такта без таймеров и числовых порогов.
      task.current = Promise.resolve().then(async () => {
        try {
          while (pending.current.size > 0) {
            const ids = [...pending.current];
            pending.current.clear();
            const requestGeneration = generation.current;
            const batch = await fetchPresenceBatch(ids);
            if (mounted.current && requestGeneration === generation.current) {
              setStatuses((previous) => ({ ...previous, ...batch }));
            }
          }
        } finally {
          task.current = null;
        }
      });
    }
    return task.current;
  }, []);

  const visibleKey = JSON.stringify([...new Set(visibleUserIds.filter(Boolean))].sort());
  useEffect(() => {
    // Ошибка фонового чтения сохраняет последний известный кэш; явный refresh отклоняется.
    void refreshPresence(JSON.parse(visibleKey) as string[]).catch(() => {});
  }, [visibleKey, refreshPresence]);

  const getPresence = useCallback((userId: string): UserPresenceDto | undefined => (
    Object.hasOwn(statuses, userId) ? statuses[userId] : undefined
  ), [statuses]);

  return { getPresence, refreshPresence };
}

export default usePresence;
