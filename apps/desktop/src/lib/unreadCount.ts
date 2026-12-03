// Единая нормализация счётчика непрочитанных сообщений (REQ-04): без fallback на reply_count.
export function resolveUnreadCount(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
  }
  if (!raw || typeof raw !== 'object') return 0;
  const rec = raw as Record<string, unknown>;
  const candidate = rec.unread !== undefined && rec.unread !== null
    ? rec.unread
    : rec.unread_count;
  if (candidate === undefined || candidate === null || candidate === '') return 0;
  const n = Number(candidate);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}
