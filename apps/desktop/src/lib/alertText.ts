// REQ-06 / ux-contracts §7.3: распознавание алертного текста по ведущему тегу `[dead_urls]`.
// Только представление: исходный текст не меняется, тег и хвост вместе дают исходную строку.

// `(?!\()` не трогает Markdown-ссылку `[docs](url)`; `(?=\s|$)` — тег должен быть отдельным токеном.
const LEADING_TAG_RE = /^\[([a-z0-9_]+)\](?!\()(?=\s|$)/;

export interface LeadingTagSplit {
  /** Имя тега без скобок (`dead_urls`) или `null`, если ведущего тега нет. */
  tag: string | null;
  /** Остаток тела без ведущих пробелов после тега; без тега — исходный текст. */
  rest: string;
}

/** Текст начинается с тега `^\[[a-z0-9_]+\]` (тег не в начале и пустой `[]` не считаются). */
export function isAlertLikeText(text: string, isBot = false): boolean {
  if (isBot) return true;
  return LEADING_TAG_RE.test(text ?? '');
}

/** Отделяет ведущий тег от остального тела для чипа `.msg-tag`. */
export function splitLeadingTag(text: string): LeadingTagSplit {
  const source = text ?? '';
  const match = LEADING_TAG_RE.exec(source);
  if (!match) return { tag: null, rest: source };
  return { tag: match[1], rest: source.slice(match[0].length).replace(/^\s+/, '') };
}
