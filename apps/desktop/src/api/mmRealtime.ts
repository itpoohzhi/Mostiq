import { apiFetch } from './client';
import type {
  LlmModelInfo,
  LlmModelsResponse,
  LlmStatus,
  LlmTokenSource,
  MmConfirmSendPayload,
  MmSendResult,
} from './realtimeTypes';

export const MM_SEND_IPC_REQUIRED = 'MM_SEND_IPC_REQUIRED';

const MM_SEND_IPC_MESSAGE = 'Отправка в Mattermost доступна только в Electron-приложении с подтверждением Main IPC';
const TOKEN_SOURCES = new Set<LlmTokenSource>(['saved', 'keychain', 'env', 'gigagateway_key_file', 'none']);

export class MmSendError extends Error {
  readonly code: string;
  readonly error_code: string;

  constructor(code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MmSendError';
    this.code = code;
    this.error_code = code;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nonEmptyStr(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function finiteNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseCheckedAt(rec: Record<string, unknown>): number | null {
  if (rec.llm_checked_at === null) return null;
  const explicit = finiteNum(rec.llm_checked_at);
  if (explicit !== undefined) return explicit;
  const fallback = finiteNum(rec.checked_at);
  return fallback && fallback > 0 ? fallback : null;
}

function normalizeModelItem(item: unknown): LlmModelInfo | null {
  if (typeof item === 'string') {
    const id = item.trim();
    return id ? { id } : null;
  }
  const rec = asRecord(item);
  const id = nonEmptyStr(rec.id);
  if (!id) return null;
  const info: LlmModelInfo = { id };
  const name = nonEmptyStr(rec.name);
  const ownedBy = nonEmptyStr(rec.owned_by);
  const obj = nonEmptyStr(rec.object);
  const created = finiteNum(rec.created);
  if (name) info.name = name;
  if (ownedBy) info.owned_by = ownedBy;
  if (obj) info.object = obj;
  if (created !== undefined) info.created = created;
  return info;
}

function normalizeLlmModels(raw: unknown): LlmModelInfo[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LlmModelInfo[] = [];
  for (const item of raw) {
    const info = normalizeModelItem(item);
    if (info && !seen.has(info.id)) {
      seen.add(info.id);
      out.push(info);
    }
  }
  return out;
}

/** Проверяет доступность Electron Main IPC для подтверждённой отправки в MM. */
export function canSendMmMessages(): boolean {
  return typeof window !== 'undefined' && typeof window.mostiq?.mmConfirmSend === 'function';
}

/**
 * Отправка сообщения в MM строго через Electron Main IPC (AD-001).
 * Передаёт только идентификаторы цели и текст без подписей канала/получателя.
 * В browser-only dev-режиме без Electron IPC безусловно отказывает (MM_SEND_IPC_REQUIRED).
 */
export async function sendMmMessage(payload: MmConfirmSendPayload): Promise<MmSendResult> {
  const confirmSend = typeof window !== 'undefined' ? window.mostiq?.mmConfirmSend : undefined;
  if (typeof confirmSend !== 'function') throw new MmSendError(MM_SEND_IPC_REQUIRED, MM_SEND_IPC_MESSAGE);
  const thread_id = String(payload?.thread_id ?? '').trim();
  const channel_id = String(payload?.channel_id ?? '').trim();
  const root_id = String(payload?.root_id ?? '').trim();
  const reply_to_post_id = String(payload?.reply_to_post_id ?? '').trim();
  const text = String(payload?.text ?? '');
  if (!thread_id && !channel_id) {
    throw new MmSendError('MM_SEND_THREAD_REQUIRED', 'Не указан thread_id или channel_id');
  }
  if (!text.trim()) throw new MmSendError('MM_SEND_EMPTY_TEXT', 'Текст сообщения не может быть пустым');
  const body: MmConfirmSendPayload = {
    ...(thread_id ? { thread_id } : {}),
    ...(channel_id ? { channel_id } : {}),
    ...(root_id ? { root_id } : {}),
    ...(reply_to_post_id ? { reply_to_post_id } : {}),
    text,
  };
  const result = await confirmSend(body);
  if (!result || typeof result !== 'object') {
    return { ok: false, error_code: 'MM_SEND_FAILED', error: 'Пустой ответ Electron IPC' };
  }
  return result;
}

/** Загружает живой каталог моделей LLM из локального ядра (GET /api/v1/settings/llm/models). */
export async function fetchLlmModels(
  options: { signal?: AbortSignal } = {},
): Promise<LlmModelsResponse> {
  const raw = await apiFetch<unknown>('/settings/llm/models', { signal: options.signal });
  const rec = asRecord(raw);
  const models = normalizeLlmModels(
    Array.isArray(raw) ? raw : (rec.models ?? rec.available_models ?? rec.data),
  );
  const llmAvailable = typeof rec.llm_available === 'boolean'
    ? rec.llm_available
    : typeof rec.ok === 'boolean'
      ? rec.ok
      : models.length > 0;
  const reason = nonEmptyStr(rec.llm_status_reason) ?? nonEmptyStr(rec.reason) ?? nonEmptyStr(rec.error) ?? null;
  const defaultModel = nonEmptyStr(rec.default_model) ?? nonEmptyStr(rec.recommended_model) ?? models[0]?.id ?? null;
  return {
    ok: typeof rec.ok === 'boolean' ? rec.ok : llmAvailable,
    models,
    default_model: defaultModel,
    recommended_model: nonEmptyStr(rec.recommended_model) ?? defaultModel,
    base_url: nonEmptyStr(rec.base_url),
    llm_available: llmAvailable,
    llm_status_reason: llmAvailable ? null : reason,
    llm_checked_at: parseCheckedAt(rec),
    error: nonEmptyStr(rec.error) ?? (llmAvailable ? null : reason),
  };
}

/** Загружает SSOT-статус доступности LLM (GET /api/v1/llm/status). */
export async function fetchLlmStatus(
  options: { refresh?: boolean; signal?: AbortSignal } = {},
): Promise<LlmStatus> {
  const path = options.refresh ? '/llm/status?refresh=1' : '/llm/status';
  const raw = await apiFetch<unknown>(path, { signal: options.signal });
  const rec = asRecord(raw);
  const models = normalizeLlmModels(rec.models ?? rec.available_models);
  const availableModels = Array.isArray(rec.available_models)
    ? rec.available_models.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : models.map((item) => item.id);
  const llmAvailable = Boolean(rec.llm_available);
  const reason = nonEmptyStr(rec.llm_status_reason) ?? nonEmptyStr(rec.reason) ?? null;
  const rawSource = nonEmptyStr(rec.token_source);
  const tokenSource = rawSource && TOKEN_SOURCES.has(rawSource as LlmTokenSource)
    ? (rawSource as LlmTokenSource)
    : undefined;
  return {
    llm_available: llmAvailable,
    llm_status_reason: llmAvailable ? null : reason,
    llm_checked_at: parseCheckedAt(rec),
    provider: nonEmptyStr(rec.provider),
    base_url: nonEmptyStr(rec.base_url),
    model: nonEmptyStr(rec.model),
    has_token: typeof rec.has_token === 'boolean' ? rec.has_token : undefined,
    token_source: tokenSource,
    passport_summary_posts: finiteNum(rec.passport_summary_posts),
    models,
    available_models: availableModels,
  };
}
