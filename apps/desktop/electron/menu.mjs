export function buildAppMenu(onCheckUpdate) {
  return [{ label: 'Giga MostIQ', submenu: [
    { label: 'О Giga MostIQ', role: 'about' },
    { label: 'Проверить обновления…', click: onCheckUpdate },
    { type: 'separator' }, { role: 'services' }, { type: 'separator' },
    { label: 'Hide Giga MostIQ', role: 'hide' }, { label: 'Hide Others', role: 'hideOthers' },
    { label: 'Show All', role: 'unhide' }, { type: 'separator' }, { label: 'Quit Giga MostIQ', role: 'quit' },
  ] }, { role: 'editMenu' }, { role: 'windowMenu' }];
}
