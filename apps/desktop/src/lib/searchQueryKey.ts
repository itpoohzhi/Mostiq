// UX-v20 REQ-02: нормализация поискового запроса. Хвостовые/лишние пробелы не меняют ключ и не перезапускают поиск.

/**
 * Обрезает края и схлопывает серии пробельных символов в один пробел ВНЕ двойных кавычек
 * (фраза `"a   b"` сохраняется как есть). Незакрытая кавычка считается открытой до конца строки.
 */
export function normalizeSearchQuery(raw: string): string {
  let out = '';
  let inQuotes = false;
  let pendingSpace = false;
  for (const ch of String(raw ?? '')) {
    if (ch === '"') {
      if (pendingSpace && out) out += ' ';
      pendingSpace = false;
      inQuotes = !inQuotes;
      out += ch;
    } else if (!inQuotes && /\s/.test(ch)) {
      pendingSpace = true;
    } else {
      if (pendingSpace && out) out += ' ';
      pendingSpace = false;
      out += ch;
    }
  }
  return out.trim();
}

/** Ключ запроса для сравнения «тот же запрос уже выполнялся» (LLM не перезапускается на косметике). */
export function searchQueryKey(raw: string): string {
  return normalizeSearchQuery(raw);
}
