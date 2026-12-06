// UX-v19 REQ-05 (RC-4/RC-5): guard гонки «просмотрели → in-flight GET /inbox вернул старый unread > 0».
// Каждый запрос списка получает монотонный seq; просмотр треда/канала, случившийся ПОЗЖЕ старта запроса,
// гасит unread в ответе. Для ЛС просмотр гасит все треды канала (RC-1).
import type { ThreadSummary } from '../api/types';

interface ViewedEntry { seq: number; settled: boolean; owner?: string }

export interface ViewedGuard {
  /** Новый seq для запроса списка (вызывать ДО fetch). */
  nextRequest(): number;
  markThread(threadId: string, channelId?: string | null, isDm?: boolean): void;
  markChannel(channelId: string): void;
  /** POST завершён: запись живёт, пока не придёт ответ запроса, стартовавшего после просмотра. */
  settle(key: string): void;
  /** POST упал — показываем реальное состояние сервера. */
  drop(key: string): void;
  has(threadId: string): boolean;
  /** Гасит unread у тредов, просмотренных после старта запроса reqSeq (reqSeq=0 — все ожидающие). */
  apply(list: ThreadSummary[], reqSeq: number): ThreadSummary[];
}

export function createViewedGuard(): ViewedGuard {
  let seq = 0;
  const threads = new Map<string, ViewedEntry>();
  const channels = new Map<string, ViewedEntry>(); // канал-уровень: ЛС и markChannelViewed
  const entryFor = (map: Map<string, ViewedEntry>, key?: string | null) => (key ? map.get(key) : undefined);
  return {
    nextRequest: () => { seq += 1; return seq; },
    markThread(threadId, channelId, isDm = false) {
      seq += 1;
      threads.set(threadId, { seq, settled: false });
      if (isDm && channelId) channels.set(channelId, { seq, settled: false, owner: threadId });
    },
    markChannel(channelId) { seq += 1; channels.set(channelId, { seq, settled: false }); },
    settle(key) { for (const map of [threads, channels]) for (const [k, e] of map) if (k === key || e.owner === key) e.settled = true; },
    drop(key) { for (const map of [threads, channels]) for (const [k, e] of [...map]) if (k === key || e.owner === key) map.delete(k); },
    has: (threadId) => threads.has(threadId),
    apply(list, reqSeq) {
      let changed = false;
      const next = list.map((t) => {
        const e = entryFor(threads, t.id);
        const c = entryFor(channels, t.channel_id);
        const guarded = (e && e.seq > reqSeq) || (c && c.seq > reqSeq);
        if (!guarded || ((t.unread ?? 0) === 0 && (t.unread_count ?? 0) === 0)) return t;
        changed = true;
        return { ...t, unread: 0, unread_count: 0 };
      });
      if (reqSeq > 0) {
        for (const map of [threads, channels]) for (const [k, e] of map) if (e.settled && e.seq < reqSeq) map.delete(k);
      }
      return changed ? next : list;
    },
  };
}
