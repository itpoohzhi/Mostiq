// Чистые трансформации выделения для панели форматирования Mattermost (REQ-06).
export interface TextSelection {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

export type MarkdownFormatAction =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'codeblock'
  | 'list'
  | 'ordered_list'
  | 'quote';

function toggleInlineWrap(state: TextSelection, marker: string): TextSelection {
  const { value, selectionStart, selectionEnd } = state;
  const before = value.slice(0, selectionStart);
  const selected = value.slice(selectionStart, selectionEnd);
  const after = value.slice(selectionEnd);
  const mLen = marker.length;

  if (selectionStart === selectionEnd) {
    const nextValue = `${before}${marker}${marker}${after}`;
    return { value: nextValue, selectionStart: selectionStart + mLen, selectionEnd: selectionStart + mLen };
  }
  if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= mLen * 2) {
    const inner = selected.slice(mLen, selected.length - mLen);
    return { value: `${before}${inner}${after}`, selectionStart, selectionEnd: selectionStart + inner.length };
  }
  if (before.endsWith(marker) && after.startsWith(marker)) {
    const nextValue = `${before.slice(0, -mLen)}${selected}${after.slice(mLen)}`;
    return { value: nextValue, selectionStart: selectionStart - mLen, selectionEnd: selectionEnd - mLen };
  }
  const nextValue = `${before}${marker}${selected}${marker}${after}`;
  return { value: nextValue, selectionStart: selectionStart + mLen, selectionEnd: selectionEnd + mLen };
}

function toggleCodeBlock(state: TextSelection): TextSelection {
  const { value, selectionStart, selectionEnd } = state;
  const before = value.slice(0, selectionStart);
  const selected = value.slice(selectionStart, selectionEnd);
  const after = value.slice(selectionEnd);
  const prefix = before && !before.endsWith('\n') ? '\n' : '';
  const suffix = after && !after.startsWith('\n') ? '\n' : '';
  const open = `${prefix}\`\`\`\n`;
  const close = `\n\`\`\`${suffix}`;
  const nextValue = `${before}${open}${selected}${close}${after}`;
  const start = selectionStart + open.length;
  return { value: nextValue, selectionStart: start, selectionEnd: start + selected.length };
}

function toggleLinePrefix(state: TextSelection, prefix: string): TextSelection {
  const { value, selectionStart, selectionEnd } = state;
  const lineStart = value.lastIndexOf('\n', Math.max(0, selectionStart - 1)) + 1;
  const rawEnd = value.indexOf('\n', selectionEnd);
  const lineEnd = rawEnd === -1 ? value.length : rawEnd;
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const allPrefixed = lines.every((l) => l.startsWith(prefix));
  const nextLines = allPrefixed
    ? lines.map((l) => l.slice(prefix.length))
    : lines.map((l) => `${prefix}${l}`);
  const nextBlock = nextLines.join('\n');
  const nextValue = `${value.slice(0, lineStart)}${nextBlock}${value.slice(lineEnd)}`;
  return { value: nextValue, selectionStart: lineStart, selectionEnd: lineStart + nextBlock.length };
}

export function applyMarkdownAction(state: TextSelection, action: MarkdownFormatAction): TextSelection {
  if (action === 'bold') return toggleInlineWrap(state, '**');
  if (action === 'italic') return toggleInlineWrap(state, '*');
  if (action === 'strike') return toggleInlineWrap(state, '~~');
  if (action === 'code') {
    const selected = state.value.slice(state.selectionStart, state.selectionEnd);
    return selected.includes('\n') ? toggleCodeBlock(state) : toggleInlineWrap(state, '`');
  }
  if (action === 'codeblock') return toggleCodeBlock(state);
  if (action === 'list') return toggleLinePrefix(state, '- ');
  if (action === 'ordered_list') return toggleLinePrefix(state, '1. ');
  return toggleLinePrefix(state, '> ');
}

export function insertMarkdownLink(state: TextSelection, label: string, url: string): TextSelection | null {
  const safeUrl = String(url || '').trim();
  if (!/^https?:\/\/\S+$/i.test(safeUrl)) return null;
  const text = String(label || '').trim() || state.value.slice(state.selectionStart, state.selectionEnd).trim() || 'ссылка';
  const snippet = `[${text}](${safeUrl})`;
  const { value, selectionStart, selectionEnd } = state;
  const nextValue = `${value.slice(0, selectionStart)}${snippet}${value.slice(selectionEnd)}`;
  const caret = selectionStart + snippet.length;
  return { value: nextValue, selectionStart: caret, selectionEnd: caret };
}

export function insertTextAtCursor(state: TextSelection, snippet: string): TextSelection {
  const { value, selectionStart, selectionEnd } = state;
  const nextValue = `${value.slice(0, selectionStart)}${snippet}${value.slice(selectionEnd)}`;
  const caret = selectionStart + snippet.length;
  return { value: nextValue, selectionStart: caret, selectionEnd: caret };
}
