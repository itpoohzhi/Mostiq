// UX-v20 REQ-05: единая проверка готовности LLM ДО любого исходящего вызова (чистый 409 вместо 502/500).
import { getAppSetting } from './notification-settings.js';
import { isLoopbackLlmUrl } from './llm-defaults.js';
import { readLlmConfig, readLlmToken } from './llm-settings.js';
import { str, fail } from './util.js';

export const LLM_UNAVAILABLE_CODE = 'llm_unavailable';
/** Устаревший «недоступный» снимок перепроверяется один раз, прежде чем отказать (VPN мог подняться). */
export const LLM_SNAPSHOT_STALE_MS = 30_000;

const REASON_TEXT = {
  LLM_DISABLED: 'LLM отключён в настройках',
  LLM_TOKEN_MISSING: 'Не задан токен LLM',
  LLM_AUTH_ERROR: 'Токен LLM отклонён',
  LLM_UNREACHABLE: 'Не удалось подключиться к LLM',
  LLM_PROBE_TIMEOUT: 'LLM не отвечает (таймаут проверки)',
};

/** 409 llm_unavailable с машинной причиной `reason` (тело ответа: { error, reason, message }). */
export function llmUnavailableError(reason) {
  const text = REASON_TEXT[reason] || `LLM недоступен${reason ? `: ${reason}` : ''}`;
  const err = fail(409, LLM_UNAVAILABLE_CODE, text);
  err.reason = reason;
  return err;
}

/** LLM выключен явно (`enabled === false`); отсутствие настройки = включён (как у search/enrich/chat). */
export function isLlmDisabled(db) {
  const saved = getAppSetting(db, 'llm_settings', null);
  return Boolean(saved) && saved.enabled === false;
}

/**
 * Бросает 409 llm_unavailable, если LLM выключен, нет токена (для не-loopback URL) или монитор считает его недоступным.
 * Кастомный LLM-клиент (тесты/встраивание) проходит без проверок. Состояние «ещё не проверялся» не блокирует.
 */
export async function assertLlmReady(db, llmMonitor, deps = {}) {
  if (deps.hasCustomLlmClient && deps.llmClient) return;
  if (isLlmDisabled(db)) throw llmUnavailableError('LLM_DISABLED');
  const env = deps.env || {};
  const cfg = readLlmConfig(db, env);
  const token = (await readLlmToken({ ...deps, db, baseUrl: cfg.base_url })) || str(env.MM_LLM_API_KEY);
  if (!token && !isLoopbackLlmUrl(cfg.base_url)) throw llmUnavailableError('LLM_TOKEN_MISSING');
  if (typeof llmMonitor?.getSnapshot !== 'function') return;
  let snap = llmMonitor.getSnapshot();
  const now = typeof deps.now === 'function' ? deps.now() : Date.now();
  const checkedAt = Number(snap.checked_at) || 0;
  if (!snap.llm_available && checkedAt > 0 && now - checkedAt > LLM_SNAPSHOT_STALE_MS && typeof llmMonitor.probe === 'function') {
    snap = await llmMonitor.probe().catch(() => snap);
  }
  if (!snap.llm_available && snap.llm_status_reason !== 'LLM_NOT_CHECKED') {
    throw llmUnavailableError(str(snap.llm_status_reason) || 'LLM_UNREACHABLE');
  }
}
