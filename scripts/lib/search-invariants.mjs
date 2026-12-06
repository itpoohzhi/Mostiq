// Храповик UX-v18 REQ-03: поиск и LLM-ассистент. Возвращает список нарушений (пустой массив = гейт пройден).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CORE = 'packages/mostiq-core/src';
const DESKTOP = 'apps/desktop/src';

function read(rootDir, rel) {
  const file = join(rootDir, rel);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

const loc = (text) => text.replace(/\n$/, '').split('\n').length;

/** @param {string} rootDir корень репозитория @returns {string[]} нарушения */
export function check(rootDir) {
  const violations = [];
  const need = (rel) => {
    const text = read(rootDir, rel);
    if (text === null) violations.push(`${rel}: файл отсутствует`);
    return text;
  };

  const api = need(`${CORE}/api.js`);
  if (api !== null) {
    if (/pattern:\s*\/\^\\\/api\\\/v1\\\/search\$\//.test(api)) violations.push(`${CORE}/api.js: маршрут /search должен жить в api-search.js`);
    if (/^\s*search:\s*async/m.test(api)) violations.push(`${CORE}/api.js: обработчик search вынесен в api-search.js`);
    if (/readLlmToken\(\s*deps\s*\)/.test(api)) violations.push(`${CORE}/api.js: readLlmToken(deps) без baseUrl читает не тот ключ keychain`);
    if (loc(api) > 285) violations.push(`${CORE}/api.js: ${loc(api)} строк > 285`);
  }

  const apiSearch = need(`${CORE}/api-search.js`);
  if (apiSearch !== null) {
    if (!/readLlmToken\(\s*\{[^}]*baseUrl:\s*cfg\.base_url/.test(apiSearch)) violations.push(`${CORE}/api-search.js: токен должен читаться с baseUrl: cfg.base_url`);
    if (!/ensureMissingUsersInDb/.test(apiSearch)) violations.push(`${CORE}/api-search.js: нет гидратации авторов (ensureMissingUsersInDb)`);
    if (/Math\.min\([^)]*,\s*8000\)/.test(apiSearch)) violations.push(`${CORE}/api-search.js: таймаут поиска урезан до 8000 мс`);
    if (loc(apiSearch) > 250) violations.push(`${CORE}/api-search.js: ${loc(apiSearch)} строк > 250`);
  }

  const assist = need(`${CORE}/search-assist.js`);
  if (assist !== null) {
    if (/catch\s*\{\s*\}/.test(assist)) violations.push(`${CORE}/search-assist.js: голый catch {} скрывает причину отказа LLM`);
    const tokens = [...assist.matchAll(/maxTokens:\s*(\d+)/g)].map((m) => Number(m[1]));
    if (!tokens.some((n) => n >= 900)) violations.push(`${CORE}/search-assist.js: основной вызов должен иметь maxTokens >= 900`);
    if (!/llm_error/.test(assist)) violations.push(`${CORE}/search-assist.js: нет структурного llm_error`);
  }

  const searchJs = need(`${CORE}/search.js`);
  if (searchJs !== null && !/ORDER BY p\.create_at DESC/.test(searchJs)) violations.push(`${CORE}/search.js: FTS без ORDER BY p.create_at DESC`);

  const sidePanel = need(`${DESKTOP}/side-panel.css`);
  if (sidePanel !== null) {
    if (/\.search-group button\s*,/.test(sidePanel)) violations.push(`${DESKTOP}/side-panel.css: конфликт специфичности .search-group button с .search-hit`);
    if (loc(sidePanel) > 290) violations.push(`${DESKTOP}/side-panel.css: ${loc(sidePanel)} строк > 290`);
  }
  const searchCss = need(`${DESKTOP}/styles/search.css`);
  if (searchCss !== null && !/\.search-group \.search-hit\s*\{/.test(searchCss)) violations.push(`${DESKTOP}/styles/search.css: нет правила .search-group .search-hit (Corner Anchoring)`);

  const thread = need(`${DESKTOP}/hooks/useThreadSession.ts`);
  if (thread !== null && loc(thread) > 275) violations.push(`${DESKTOP}/hooks/useThreadSession.ts: ${loc(thread)} строк > 275`);
  const workspace = need(`${DESKTOP}/components/SearchWorkspace.tsx`);
  if (workspace !== null && !/SearchLlmPanel/.test(workspace)) violations.push(`${DESKTOP}/components/SearchWorkspace.tsx: не подключён SearchLlmPanel`);

  return violations;
}
