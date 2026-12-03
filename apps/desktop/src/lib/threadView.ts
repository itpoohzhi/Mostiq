// Локальный клиентский API и оптимистичное обновление просмотра треда (REQ-04).
import { apiFetch } from '../api/client';
import type { ThreadSummary } from '../api/types';

export interface ThreadViewResponse {
  ok: boolean;
  thread_id: string;
  channel_id: string;
  team_id: string;
  unread_count: number;
  was_unread: number;
}

export function clearThreadUnreadInList(threads: ThreadSummary[], threadId: string): ThreadSummary[] {
  let changed = false;
  const next = threads.map((t) => {
    if (t.id !== threadId) return t;
    if ((t.unread ?? 0) === 0 && (t.unread_count ?? 0) === 0) return t;
    changed = true;
    return { ...t, unread: 0, unread_count: 0 };
  });
  return changed ? next : threads;
}

export async function markThreadViewedRequest(threadId: string): Promise<ThreadViewResponse | null> {
  const id = String(threadId || '').trim();
  if (!id) return null;
  return apiFetch<ThreadViewResponse>(`/threads/${encodeURIComponent(id)}/view`, {
    method: 'POST',
    body: {},
  });
}
