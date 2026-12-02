export const CRITICAL_STATUSES = new Set<string>(['needs_reply', 'overdue', 'snoozed']);

export interface TriageExplainOptions {
  status?: string;
  lastIsMe?: boolean;
  needsReplyReason?: string | null;
}

export function isCriticalThreadStatus(status?: string | null): boolean {
  return Boolean(status && CRITICAL_STATUSES.has(status));
}

export function resolveTriageExplainText(opts: TriageExplainOptions): string {
  if (opts.lastIsMe) return 'Вы уже ответили — отметка не требуется';
  if (opts.status === 'no_reply_needed') return 'Отмечено: ответ не требуется';
  if (opts.needsReplyReason) return `Почему в «Нужен ответ»: ${opts.needsReplyReason}`;
  if (opts.status === 'answered') return 'Отмечено: вы ответили';
  return 'Обычный тред канала (без пинга, ЛС или ответа вам)';
}

export function buildThreadCountLabel(postsCount?: number): string | null {
  return typeof postsCount === 'number' ? `Тред · ${postsCount} сообщ.` : null;
}

export function buildThreadCountChip(postsCount?: number): string | null {
  return typeof postsCount === 'number' ? String(postsCount) : null;
}
