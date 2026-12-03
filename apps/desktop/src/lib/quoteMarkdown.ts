/** UX v5 REQ-04: Markdown-цитата выделения для черновика ответа (тред и лента канала). */

function normalize(text: unknown): string {
  if (typeof text !== 'string') return '';
  return text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').trim();
}

/** Построчный `> line` + завершающая пустая строка, чтобы курсор оказывался под цитатой. */
export function formatMarkdownBlockquote(text: string): string {
  const value = normalize(text);
  if (!value) return '';
  const lines = value.split('\n').map((line) => {
    const trimmed = line.replace(/\s+$/, '');
    return trimmed.trim() ? `> ${trimmed}` : '>';
  });
  return `${lines.join('\n')}\n\n`;
}

export interface QuoteInsertResult {
  value: string;
  caret: number;
}

/** Сохраняет уже набранный черновик, добавляя цитату с переводом строки. */
export function insertQuoteIntoDraft(currentValue: string, quoteText: string): QuoteInsertResult {
  const base = typeof currentValue === 'string' ? currentValue : '';
  const quote = formatMarkdownBlockquote(quoteText);
  if (!quote) return { value: base, caret: base.length };
  const separator = base.length > 0 && !base.endsWith('\n') ? '\n' : '';
  const value = `${base}${separator}${quote}`;
  return { value, caret: value.length };
}
