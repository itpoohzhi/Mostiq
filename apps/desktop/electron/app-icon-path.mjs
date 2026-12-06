// Путь к иконке приложения (macOS Dock / Windows taskbar) без зависимости от `electron`.
// Модуль намеренно чистый ESM: его можно импортировать и из main, и из node:test.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// appRoot по умолчанию — корень apps/desktop (каталог на уровень выше electron/).
export function resolveAppIconPath(appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  return path.join(appRoot, 'electron', 'assets', 'app-icon.png');
}

export default resolveAppIconPath;
