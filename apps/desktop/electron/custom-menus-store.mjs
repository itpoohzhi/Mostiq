// Персистентное хранилище пользовательских меню в dataDir/custom-menus.json (вне .app и Google Drive).
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CUSTOM_MENUS_FILENAME = 'custom-menus.json';
export const MAX_CUSTOM_MENUS = 10;
export const MAX_ITEMS_PER_MENU = 25;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const writeQueues = new Map();

function fail(errorCode, errorMessage) {
  return { ok: false, errorCode, errorMessage };
}

export function resolveCustomMenusPath(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new Error('Требуется корректный dataDir');
  }
  return path.join(dataDir, CUSTOM_MENUS_FILENAME);
}

export function validateCustomMenuUrl(raw) {
  if (typeof raw !== 'string') return null;
  if (CONTROL_CHAR_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function validateCustomMenusConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('CUSTOM_MENUS_INVALID', 'Конфигурация меню должна быть объектом');
  }
  if (raw.version !== 1) {
    return fail('CUSTOM_MENUS_INVALID', 'Поддерживается только версия конфигурации меню 1');
  }
  if (!Array.isArray(raw.menus)) {
    return fail('CUSTOM_MENUS_INVALID', 'Поле menus должно быть массивом');
  }
  if (raw.menus.length > MAX_CUSTOM_MENUS) {
    return fail('CUSTOM_MENUS_INVALID', `Допускается не более ${MAX_CUSTOM_MENUS} пользовательских меню`);
  }
  const menus = [];
  for (let i = 0; i < raw.menus.length; i += 1) {
    const m = raw.menus[i];
    if (!m || typeof m !== 'object' || Array.isArray(m)) {
      return fail('CUSTOM_MENUS_INVALID', `Меню #${i + 1} должно быть объектом`);
    }
    if (typeof m.id !== 'string' || !ID_RE.test(m.id)) {
      return fail('CUSTOM_MENUS_INVALID', `Меню #${i + 1} имеет недопустимый идентификатор`);
    }
    if (typeof m.label !== 'string' || CONTROL_CHAR_RE.test(m.label)) {
      return fail('CUSTOM_MENUS_INVALID', `Название меню #${i + 1} содержит недопустимые символы`);
    }
    const label = m.label.trim();
    if (label.length < 1 || label.length > 40) {
      return fail('CUSTOM_MENUS_INVALID', `Название меню #${i + 1} должно содержать от 1 до 40 символов`);
    }
    if (!Array.isArray(m.items)) {
      return fail('CUSTOM_MENUS_INVALID', `Пункты меню «${label}» должны быть массивом`);
    }
    if (m.items.length > MAX_ITEMS_PER_MENU) {
      return fail('CUSTOM_MENUS_INVALID', `В меню «${label}» допускается не более ${MAX_ITEMS_PER_MENU} ссылок`);
    }
    const items = [];
    for (let j = 0; j < m.items.length; j += 1) {
      const it = m.items[j];
      if (!it || typeof it !== 'object' || Array.isArray(it)) {
        return fail('CUSTOM_MENUS_INVALID', `Пункт #${j + 1} в меню «${label}» должен быть объектом`);
      }
      if (typeof it.id !== 'string' || !ID_RE.test(it.id)) {
        return fail('CUSTOM_MENUS_INVALID', `Пункт #${j + 1} в меню «${label}» имеет недопустимый id`);
      }
      if (typeof it.label !== 'string' || CONTROL_CHAR_RE.test(it.label)) {
        return fail('CUSTOM_MENUS_INVALID', `Название ссылки #${j + 1} в меню «${label}» некорректно`);
      }
      const itemLabel = it.label.trim();
      if (itemLabel.length < 1 || itemLabel.length > 60) {
        return fail('CUSTOM_MENUS_INVALID', `Название ссылки #${j + 1} в меню «${label}» — от 1 до 60 символов`);
      }
      const safeUrl = validateCustomMenuUrl(it.url);
      if (!safeUrl) {
        return fail('CUSTOM_MENUS_INVALID', `Некорректный URL в меню «${label}» («${itemLabel}»): разрешены только http/https`);
      }
      items.push({ id: it.id, label: itemLabel, url: safeUrl });
    }
    menus.push({ id: m.id, label, items });
  }
  return { ok: true, config: { version: 1, menus } };
}

function inspectPath(targetPath, expectedKind, fsImpl) {
  try {
    const stat = fsImpl.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      return {
        ok: false,
        exists: true,
        errorCode: 'CUSTOM_MENUS_SYMLINK',
        errorMessage: 'Путь пользовательских меню является символической ссылкой и отклонён по политике безопасности',
      };
    }
    if (expectedKind === 'dir' && !stat.isDirectory()) {
      return { ok: false, exists: true, errorCode: 'CUSTOM_MENUS_IO_ERROR', errorMessage: 'Каталог данных повреждён' };
    }
    if (expectedKind === 'file' && !stat.isFile()) {
      return { ok: false, exists: true, errorCode: 'CUSTOM_MENUS_CORRUPT', errorMessage: 'Файл custom-menus.json повреждён и не был перезаписан' };
    }
    return { ok: true, exists: true };
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true, exists: false };
    return { ok: false, exists: false, errorCode: 'CUSTOM_MENUS_IO_ERROR', errorMessage: 'Не удалось проверить путь пользовательских меню' };
  }
}

export async function readCustomMenus(dataDir, fsImpl = fs) {
  let filePath;
  try {
    filePath = resolveCustomMenusPath(dataDir);
  } catch {
    return fail('CUSTOM_MENUS_INVALID', 'Некорректный каталог данных');
  }
  const dirCheck = inspectPath(dataDir, 'dir', fsImpl);
  if (!dirCheck.ok) return fail(dirCheck.errorCode, dirCheck.errorMessage);
  if (!dirCheck.exists) return { ok: true, config: { version: 1, menus: [] }, exists: false };

  const fileCheck = inspectPath(filePath, 'file', fsImpl);
  if (!fileCheck.ok) return fail(fileCheck.errorCode, fileCheck.errorMessage);
  if (!fileCheck.exists) return { ok: true, config: { version: 1, menus: [] }, exists: false };

  let parsed;
  try {
    const rawText = fsImpl.readFileSync(filePath, 'utf8');
    parsed = JSON.parse(rawText);
  } catch {
    return fail('CUSTOM_MENUS_CORRUPT', 'Файл custom-menus.json повреждён и не был перезаписан');
  }
  const validated = validateCustomMenusConfig(parsed);
  if (!validated.ok) {
    return fail('CUSTOM_MENUS_CORRUPT', 'Файл custom-menus.json повреждён и не был перезаписан');
  }
  return { ok: true, config: validated.config, exists: true };
}

function runSerialized(dataDir, task) {
  const key = path.resolve(dataDir);
  const prev = writeQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  const cleanup = next.finally(() => {
    if (writeQueues.get(key) === cleanup) writeQueues.delete(key);
  });
  writeQueues.set(key, cleanup);
  return next;
}

export async function writeCustomMenus(dataDir, rawConfig, fsImpl = fs) {
  let filePath;
  try {
    filePath = resolveCustomMenusPath(dataDir);
  } catch {
    return fail('CUSTOM_MENUS_INVALID', 'Некорректный каталог данных');
  }
  const validated = validateCustomMenusConfig(rawConfig);
  if (!validated.ok) return validated;

  return runSerialized(dataDir, async () => {
    const preDir = inspectPath(dataDir, 'dir', fsImpl);
    if (!preDir.ok) return fail(preDir.errorCode, preDir.errorMessage);
    try {
      if (!preDir.exists) fsImpl.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    } catch {
      return fail('CUSTOM_MENUS_IO_ERROR', 'Не удалось создать каталог для пользовательских меню');
    }
    const postDir = inspectPath(dataDir, 'dir', fsImpl);
    if (!postDir.ok) return fail(postDir.errorCode, postDir.errorMessage);

    const fileCheck = inspectPath(filePath, 'file', fsImpl);
    if (!fileCheck.ok && fileCheck.errorCode === 'CUSTOM_MENUS_SYMLINK') {
      return fail(fileCheck.errorCode, fileCheck.errorMessage);
    }

    const tmpPath = path.join(dataDir, `${CUSTOM_MENUS_FILENAME}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
    const payload = `${JSON.stringify(validated.config, null, 2)}\n`;
    let fd = null;
    try {
      fd = fsImpl.openSync(tmpPath, fsImpl.constants.O_WRONLY | fsImpl.constants.O_CREAT | fsImpl.constants.O_EXCL, 0o600);
      fsImpl.writeFileSync(fd, payload, 'utf8');
      fsImpl.fsyncSync(fd);
      fsImpl.closeSync(fd);
      fd = null;
      fsImpl.chmodSync(tmpPath, 0o600);
      fsImpl.renameSync(tmpPath, filePath);
      return { ok: true, config: validated.config };
    } catch {
      if (fd !== null) {
        try { fsImpl.closeSync(fd); } catch {}
      }
      try { fsImpl.unlinkSync(tmpPath); } catch {}
      return fail('CUSTOM_MENUS_IO_ERROR', 'Не удалось сохранить файл пользовательских меню');
    }
  });
}
