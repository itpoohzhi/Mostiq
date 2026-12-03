// REQ-04: контекстное меню выделенного текста — русские пункты + «Цитировать» (без Node/рендерер-доступа).
const MAX_SELECTION_CHARS = 4000;

export function sanitizeSelectionText(text) {
  const raw = typeof text === 'string' ? text : text == null ? '' : String(text);
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const chars = Array.from(normalized);
  return chars.length <= MAX_SELECTION_CHARS ? normalized : chars.slice(0, MAX_SELECTION_CHARS).join('');
}

export function buildContextMenuTemplate({ selectionText = '', isEditable = false, editFlags = null, onQuote = null } = {}) {
  const selection = sanitizeSelectionText(selectionText);
  const flags = editFlags && typeof editFlags === 'object' ? editFlags : {};
  const items = [];
  if (selection.trim()) {
    items.push({ label: 'Цитировать', click: () => { if (typeof onQuote === 'function') onQuote(selection); } });
    items.push({ type: 'separator' });
  }
  if (isEditable) items.push({ label: 'Вырезать', role: 'cut', enabled: Boolean(flags.canCut) });
  items.push({ label: 'Копировать', role: 'copy', enabled: Boolean(flags.canCopy || selection.trim()) });
  if (isEditable) items.push({ label: 'Вставить', role: 'paste', enabled: Boolean(flags.canPaste) });
  items.push({ label: 'Выделить всё', role: 'selectAll', enabled: flags.canSelectAll !== false });
  return items;
}
