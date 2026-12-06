// Форматирование карточки результата поиска: время, инициал автора, причины отказа LLM-ассистента.

/** Время хита: текущий год — «14 нояб., 22:13», иной год — «14 нояб. 2023 г.». Пустая строка при некорректной дате. */
export function formatSearchTime(ts: number, now: Date = new Date()): string {
  const date = new Date(ts);
  if (!(ts > 0) || Number.isNaN(date.getTime())) return '';
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Первая буква имени/логина в верхнем регистре, иначе «?». */
export function authorInitial(...names: Array<string | null | undefined>): string {
  for (const raw of names) {
    const first = Array.from((raw ?? '').trim().replace(/^@/, ''))[0];
    if (first) return first.toUpperCase();
  }
  return '?';
}

const REASON_TEXT: Array<[RegExp, string]> = [
  [/^LLM_NO_TOKEN$/, 'не задан токен'],
  [/^LLM_DISABLED$/, 'отключён в настройках'],
  [/^LLM_NO_(MODEL|BASE_URL)$/, 'не настроен'],
  [/^LLM_TIMEOUT$/, 'превышено время ожидания'],
  [/^LLM_AUTH$/, 'токен отклонён (401/403)'],
  [/^LLM_HTTP_/, 'сервис вернул ошибку'],
  [/^LLM_NETWORK$/, 'нет связи с GigaGateway'],
  [/^LLM_(PARSE|EMPTY)$/, 'ответ не распознан'],
];

/** Человекочитаемая причина по коду llm_error; неизвестный код → сообщение ядра либо общая формулировка. */
export function llmReasonText(code: string | null | undefined, message?: string | null): string {
  const hit = REASON_TEXT.find(([re]) => re.test(code ?? ''));
  return hit ? hit[1] : (message?.trim() || 'причина неизвестна');
}
