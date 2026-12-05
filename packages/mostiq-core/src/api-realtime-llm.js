// Realtime/LLM роуты (AD-001/AD-003): доверенный prepare по SQLite (threads/channels/users),
// fail-closed отправка с ОБЕИМИ уликами (confirm_token + HMAC X-Mostiq-Send-Consent),
// живой каталог моделей GigaGateway и SSOT-статус LLM. Монтируется из api.js (<=5 строк).
import { prepareMmSend, sendMmMessage, getMmSendConsentStore } from './mm-send.js';
import { getLlmMonitor, getLlmStatusSnapshot } from './llm-status.js';
import { str } from './util.js';

export const REALTIME_LLM_ROUTES = [
  { method: 'POST', pattern: /^\/api\/v1\/mm\/send\/prepare$/, name: 'mmSendPrepare' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/send$/, name: 'mmSend' },
  { method: 'GET', pattern: /^\/api\/v1\/settings\/llm\/models$/, name: 'llmModels' },
  { method: 'GET', pattern: /^\/api\/v1\/llm\/status$/, name: 'llmStatus' },
];

const ok = (body) => ({ status: 200, body });
const flagOn = (query, name) => ['1', 'true', 'yes'].includes(str(query?.get(name)).toLowerCase());

// Заголовок подписи берём ТОЛЬКО из HTTP-заголовка от Electron Main, не из тела рендерера.
function consentHeaderOf(req) {
  return str(req?.headers?.['x-mostiq-send-consent']).trim();
}

// Из тела принимаем только недоверенные поля ввода; доверенные метки канала/получателя
// всегда вычисляются ядром по SQLite в prepareMmSend (mm-send.js).
function sendPayloadOf(params, body = {}) {
  return {
    thread_id: str(params[0]),
    text: str(body.text),
    confirm_token: str(body.confirm_token).trim(),
    confirmed: body.confirmed === true,
    root_id: str(body.root_id),
    ...(body?.reply_to_post_id ? { reply_to_post_id: str(body.reply_to_post_id).trim() } : {}),
  };
}

// Регистрация обработчиков. deps.consentVerifier — единственный разрешённый обход env-секрета
// (явный DI из createServer для изолированных unit-тестов); без секрета и без DI — всегда 403.
export function registerRealtimeLlmRoutes(deps) {
  const { db, dataDir, env, now, emit } = deps;
  const store = () => getMmSendConsentStore(db, { now });
  return {
    // Доверенный preview: { confirm_token, channel_id, root_id, channel_name, recipient_label,
    // text_preview, text_sha256, expires_at } — только из SQLite, метки рендерера игнорируются.
    mmSendPrepare: ({ body }) => ok(prepareMmSend(db, body, { store: store() })),
    // Fail-closed: mm-send.js безусловно отказывает 403 MM_SEND_IPC_REQUIRED при пустом MM_SEND_IPC_SECRET;
    // иначе требуются ОБА доказательства (неиспользованный confirm_token + валидный HMAC),
    // без confirmed=true -> 400 MM_SEND_CONFIRMATION_REQUIRED. Сеть в MM — только после проверок.
    mmSend: async ({ params, body, req }) => ok(await sendMmMessage(db, dataDir, sendPayloadOf(params, body), {
      env,
      store: store(),
      consentVerifier: typeof deps.consentVerifier === 'function' ? deps.consentVerifier : null,
      consentHeader: consentHeaderOf(req),
      fetchImpl: deps.mmSendFetch || deps.fetchImpl || globalThis.fetch,
      emit,
    })),
    // Живой каталог /models с fallback saved -> Kimi-K2.6 -> первый доступный (pickDefaultModel).
    llmModels: async () => ok(await getLlmMonitor(deps).listModels()),
    // SSOT-снимок LlmHealthMonitor; ?refresh=1 запускает одиночную пробу /models (SSE llm.status).
    llmStatus: async ({ query }) => {
      const monitor = getLlmMonitor(deps);
      if (flagOn(query, 'refresh') && monitor) return ok(await monitor.probe());
      return ok(getLlmStatusSnapshot(deps));
    },
  };
}
