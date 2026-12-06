// Канонические русские подписи и семантические тона статусов (spec §1.3, §4).

export type ThreadStatusTone = 'wait' | 'info' | 'done' | 'muted' | 'neutral';
export type CoreStatusTone = 'success' | 'warning' | 'danger' | 'neutral';

export interface ThreadStatusMeta {
  label: string;
  tone: ThreadStatusTone;
}

export interface CoreStatusMeta {
  label: string;
  tone: CoreStatusTone;
}

const UNKNOWN_THREAD_STATUS: ThreadStatusMeta = {
  label: 'Статус уточняется',
  tone: 'neutral',
};

export const THREAD_STATUS_LABELS: Readonly<Record<string, ThreadStatusMeta>> = {
  needs_reply: { label: 'Требует ответа', tone: 'wait' },
  waiting: { label: 'Ждёт ответа', tone: 'info' },
  replied: { label: 'Ответили', tone: 'done' },
  answered: { label: 'Ответили', tone: 'done' },
  not_needed: { label: 'Не требуется', tone: 'muted' },
  no_reply_needed: { label: 'Не требуется', tone: 'muted' },
  muted: { label: 'Не требуется', tone: 'muted' },
};

export function formatThreadStatusLabel(status?: string | null): ThreadStatusMeta {
  const key = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (key && Object.prototype.hasOwnProperty.call(THREAD_STATUS_LABELS, key)) {
    return THREAD_STATUS_LABELS[key];
  }
  return UNKNOWN_THREAD_STATUS;
}

const CORE_STATUS_LABELS: Readonly<Record<string, CoreStatusMeta>> = {
  ready: { label: 'Ядро: работает', tone: 'success' },
  starting: { label: 'Ядро: запускается…', tone: 'warning' },
  stopped: { label: 'Ядро: остановлено', tone: 'danger' },
  error: { label: 'Ядро: ошибка', tone: 'danger' },
};

export function formatCoreStatusLabel(state?: string | null): CoreStatusMeta {
  const key = typeof state === 'string' ? state.trim().toLowerCase() : '';
  if (key && Object.prototype.hasOwnProperty.call(CORE_STATUS_LABELS, key)) {
    return CORE_STATUS_LABELS[key];
  }
  return { label: 'Ядро: подключается…', tone: 'neutral' };
}

const LLM_REASON_LABELS: Readonly<Record<string, string>> = {
  LLM_TOKEN_MISSING: 'Не задан токен LLM',
  LLM_AUTH_ERROR: 'Токен LLM отклонён — обновите токен',
  LLM_PROBE_TIMEOUT: 'Проверка LLM превысила время ожидания',
  LLM_TIMEOUT: 'LLM не ответил вовремя — повторите запрос',
  LLM_UNREACHABLE: 'Не удалось подключиться к LLM',
  LLM_DISABLED: 'LLM отключён в настройках',
  LLM_NOT_CHECKED: 'Доступность LLM ещё проверяется',
  LLM_BASE_URL_EMPTY: 'Не указан адрес LLM (Base URL)',
};

export function formatLlmReason(reason?: string | null, fallback = 'LLM недоступен'): string {
  const trimmed = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmed) return fallback;
  return LLM_REASON_LABELS[trimmed] ?? trimmed;
}
