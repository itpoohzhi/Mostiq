// Полностью русское верхнее меню приложения macOS + пользовательские меню ссылок.
import { validateCustomMenuUrl } from './custom-menus-store.mjs';

function buildCustomSubmenus(customMenus, onOpenExternal) {
  if (!Array.isArray(customMenus)) return [];
  const result = [];
  for (const menu of customMenus) {
    if (!menu || typeof menu !== 'object') continue;
    const label = typeof menu.label === 'string' ? menu.label.trim() : '';
    if (!label) continue;
    const items = Array.isArray(menu.items) ? menu.items : [];
    const submenu = items.length
      ? items
        .filter((item) => item && typeof item === 'object' && typeof item.label === 'string' && item.label.trim())
        .map((item) => ({
          label: item.label.trim(),
          click: () => {
            const safeUrl = validateCustomMenuUrl(item.url);
            if (safeUrl && typeof onOpenExternal === 'function') onOpenExternal(safeUrl);
          },
        }))
      : [];
    result.push({
      label,
      submenu: submenu.length ? submenu : [{ label: 'Нет ссылок', enabled: false }],
    });
  }
  return result;
}

export function buildAppMenu(onCheckUpdateOrOptions) {
  const opts = typeof onCheckUpdateOrOptions === 'function'
    ? { onCheckUpdate: onCheckUpdateOrOptions }
    : (onCheckUpdateOrOptions && typeof onCheckUpdateOrOptions === 'object' ? onCheckUpdateOrOptions : {});
  const { onCheckUpdate, onOpenCustomMenus, customMenus = [], onOpenExternal } = opts;

  return [
    {
      label: 'Giga MostIQ',
      submenu: [
        { label: 'О Giga MostIQ', role: 'about' },
        { label: 'Проверить обновления…', click: onCheckUpdate },
        { label: 'Настроить меню ссылок…', click: () => onOpenCustomMenus?.() },
        { type: 'separator' },
        { label: 'Скрыть Giga MostIQ', role: 'hide', accelerator: 'Command+H' },
        { label: 'Скрыть остальные', role: 'hideOthers', accelerator: 'Option+Command+H' },
        { label: 'Показать все', role: 'unhide' },
        { type: 'separator' },
        { label: 'Выход из Giga MostIQ', role: 'quit', accelerator: 'Command+Q' },
      ],
    },
    {
      label: 'Правка',
      submenu: [
        { label: 'Отменить', role: 'undo' },
        { label: 'Повторить', role: 'redo' },
        { type: 'separator' },
        { label: 'Вырезать', role: 'cut' },
        { label: 'Копировать', role: 'copy' },
        { label: 'Вставить', role: 'paste' },
        { label: 'Вставить без форматирования', role: 'pasteAndMatchStyle' },
        { label: 'Выбрать все', role: 'selectAll' },
      ],
    },
    {
      label: 'Окно',
      submenu: [
        { label: 'Свернуть', role: 'minimize' },
        { label: 'Увеличить', role: 'zoom' },
        { type: 'separator' },
        { label: 'Закрыть окно', role: 'close' },
        { label: 'Все окна на передний план', role: 'front' },
      ],
    },
    ...buildCustomSubmenus(customMenus, onOpenExternal),
  ];
}
