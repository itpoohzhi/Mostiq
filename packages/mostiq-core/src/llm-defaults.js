// SSOT дефолтов LLM: GigaChat через Cloud.ru Evolution Foundation Models (primary) и GigaGateway (пресет).

export const CLOUDRU_BASE_URL = 'https://foundation-models.api.cloud.ru/v1';
export const CLOUDRU_DEFAULT_MODEL = 'GigaChat/GigaChat-4-708B-A41';
export const GIGAGATEWAY_BASE_URL = 'https://gigagateway.eye.salute.ru/litellm/v1';
export const GIGAGATEWAY_DEFAULT_MODEL = 'web-access/moonshotai/Kimi-K2.6';

export const DEFAULT_LLM_PROVIDER = 'cloudru';
export const DEFAULT_LLM_BASE_URL = CLOUDRU_BASE_URL;
export const DEFAULT_LLM_MODEL = CLOUDRU_DEFAULT_MODEL;

// Env-токены строго по провайдеру baseUrl (первая непустая побеждает) — чужой ключ на чужой хост не уходит.
export const CLOUDRU_ENV_TOKEN_KEYS = Object.freeze(['CLOUDRU_API_KEY', 'MM_LLM_API_KEY']);
export const GIGAGATEWAY_ENV_TOKEN_KEYS = Object.freeze(['GIGAGATEWAY_API_KEY', 'LITELLM_KEY', 'MM_LLM_API_KEY']);
export const CUSTOM_ENV_TOKEN_KEYS = Object.freeze(['MM_LLM_API_KEY']);
export const LLM_ENV_TOKEN_KEYS = Object.freeze([...new Set([...CLOUDRU_ENV_TOKEN_KEYS, ...GIGAGATEWAY_ENV_TOKEN_KEYS])]);

const CLOUDRU_HOST = 'foundation-models.api.cloud.ru';

export function isCloudRuUrl(rawUrl = '') {
  try {
    const parsed = new URL(String(rawUrl));
    return parsed.protocol === 'https:' && parsed.hostname.toLowerCase().replace(/\.$/, '') === CLOUDRU_HOST;
  } catch {
    return false;
  }
}

// WHATWG URL нормализует [::ffff:127.0.0.1] в [::ffff:7f00:1] — оба вида считаются loopback.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1']);
const MAPPED_LOOPBACK_RE = /^::ffff:127\.\d+\.\d+\.\d+$/;

// Токен не обязателен только для локального (loopback) LLM-сервера.
export function isLoopbackLlmUrl(rawUrl = '') {
  try {
    const host = new URL(String(rawUrl)).hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
    return LOOPBACK_HOSTS.has(host) || MAPPED_LOOPBACK_RE.test(host);
  } catch {
    return false;
  }
}
