// Строгая канонизация путей, запрет Google Drive и symlink/hardlink-escape.
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fail, str } from './util.js';

const DRIVE_MARKERS_RE = [
  /\/мой диск(\/|$)/i,
  /\/my drive(\/|$)/i,
  /googledrive/i,
  /cloudstorage\/googledrive/i,
  /google drive/i,
];

const DARWIN_ROOT_SYMLINKS = new Set(['/tmp', '/var', '/etc']);

export function expandHome(p) {
  const s = str(p);
  if (s === '~') return homedir();
  if (s.startsWith('~/')) return path.join(homedir(), s.slice(2));
  return s;
}

function requireNonEmptyPath(rawPath, code = 'PATH_EMPTY', msg = 'Пустой путь') {
  const trimmed = str(rawPath).trim();
  if (!trimmed) throw fail(400, code, msg);
  return trimmed;
}

export function isDrivePathString(rawPath) {
  const expanded = expandHome(str(rawPath)).trim();
  if (!expanded) return false;
  const rawNorm = expanded.replace(/\\/g, '/');
  const absNorm = path.resolve(expanded).replace(/\\/g, '/');
  return [rawNorm, absNorm].some((candidate) =>
    DRIVE_MARKERS_RE.some((re) => re.test(candidate)),
  );
}

function existsLstat(target) {
  try {
    return lstatSync(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

function canonicalizeNearestRaw(absPath) {
  let cur = absPath;
  const tail = [];
  while (true) {
    const st = existsLstat(cur);
    if (st) {
      const realBase = realpathSync(cur);
      return tail.length ? path.join(realBase, ...tail) : realBase;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return absPath;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
}

export function resolveCanonicalExisting(rawPath) {
  const trimmed = requireNonEmptyPath(rawPath);
  const abs = path.resolve(expandHome(trimmed));
  try {
    return realpathSync(abs);
  } catch (err) {
    throw fail(400, 'PATH_NOT_FOUND', `Путь не существует: ${abs} (${err?.code || err?.message})`);
  }
}

function assertNoSymlinksOnExistingSegments(absPath) {
  const parsed = path.parse(absPath);
  const rel = absPath.slice(parsed.root.length);
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = parsed.root;
  for (const part of parts) {
    cur = path.join(cur, part);
    const st = existsLstat(cur);
    if (!st) break;
    const isDarwinSysLink = process.platform === 'darwin' && DARWIN_ROOT_SYMLINKS.has(cur);
    if (!isDarwinSysLink && st.isSymbolicLink()) {
      throw fail(403, 'SYMLINK_FORBIDDEN', `Симлинк в пути запрещён: ${cur}`);
    }
  }
}

export function resolveCanonicalNearestParent(rawPath) {
  const trimmed = requireNonEmptyPath(rawPath);
  const abs = path.resolve(expandHome(trimmed));
  assertNoSymlinksOnExistingSegments(abs);
  let cur = abs;
  const tail = [];
  while (true) {
    const st = existsLstat(cur);
    if (st) {
      if (tail.includes('..')) {
        throw fail(403, 'SYMLINK_FORBIDDEN', `Недопустимый переход '..' в пути: ${rawPath}`);
      }
      const realBase = realpathSync(cur);
      return tail.length ? path.join(realBase, ...tail) : realBase;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return abs;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
}

export function isDrivePathCanonical(rawPath) {
  const trimmed = str(rawPath).trim();
  if (!trimmed) return false;
  if (isDrivePathString(trimmed)) return true;
  const abs = path.resolve(expandHome(trimmed));
  const canonical = canonicalizeNearestRaw(abs);
  return isDrivePathString(canonical);
}

export function assertNotDrivePath(rawPath, code = 'DRIVE_WRITE_FORBIDDEN') {
  if (isDrivePathCanonical(rawPath)) {
    throw fail(400, code, `Запись или доступ к Google Drive запрещены: ${rawPath}`);
  }
}

export function assertWritablePathStrict(targetPath, baseDir) {
  assertNotDrivePath(targetPath);
  assertNotDrivePath(baseDir);
  const canonicalBase = resolveCanonicalNearestParent(baseDir);
  const absTarget = path.resolve(expandHome(requireNonEmptyPath(targetPath)));
  const targetLstat = existsLstat(absTarget);
  if (targetLstat?.isSymbolicLink()) {
    throw fail(403, 'SYMLINK_FORBIDDEN', `Целевой путь является симлинком: ${absTarget}`);
  }
  const canonicalTarget = targetLstat
    ? resolveCanonicalNearestParent(absTarget)
    : resolveCanonicalNearestParent(absTarget);
  if (canonicalTarget !== canonicalBase && !canonicalTarget.startsWith(canonicalBase + path.sep)) {
    throw fail(403, 'DATA_DIR_ESCAPE', `Путь выходит за пределы каталога: ${canonicalTarget}`);
  }
  return canonicalTarget;
}

export function validateAgentHomeDir(rawDir) {
  const trimmed = requireNonEmptyPath(rawDir, 'AGENT_HOME_EMPTY', 'Каталог агента не задан');
  const abs = path.resolve(expandHome(trimmed));
  if (isDrivePathCanonical(abs)) {
    throw fail(400, 'AGENT_HOME_DRIVE_FORBIDDEN', `Каталог агента не может быть в Google Drive: ${abs}`);
  }
  const lst = existsLstat(abs);
  if (!lst) {
    throw fail(400, 'AGENT_HOME_NOT_DIR', `Каталог агента не существует: ${abs}`);
  }
  if (lst.isSymbolicLink()) {
    throw fail(400, 'AGENT_HOME_SYMLINK_FORBIDDEN', `Каталог агента не может быть симлинком: ${abs}`);
  }
  if (!lst.isDirectory()) {
    throw fail(400, 'AGENT_HOME_NOT_DIR', `Путь агента не является каталогом: ${abs}`);
  }
  const canonical = realpathSync(abs);
  if (isDrivePathString(canonical)) {
    throw fail(400, 'AGENT_HOME_DRIVE_FORBIDDEN', `Каталог агента ведёт в Google Drive: ${canonical}`);
  }
  if (!statSync(canonical).isDirectory()) {
    throw fail(400, 'AGENT_HOME_NOT_DIR', `Канонический путь агента не является каталогом: ${canonical}`);
  }
  return canonical;
}

export function resolveAgentsFileInHome(homeDir) {
  const canonicalHome = validateAgentHomeDir(homeDir);
  const filePath = path.join(canonicalHome, 'AGENTS.md');
  const st = existsLstat(filePath);
  if (st) {
    if (st.isSymbolicLink() || st.nlink > 1) {
      throw fail(403, 'AGENTS_LINK_FORBIDDEN', `AGENTS.md не может быть симлинком или hardlink: ${filePath}`);
    }
    if (!st.isFile()) {
      throw fail(403, 'AGENTS_NOT_FILE', `AGENTS.md не является обычным файлом: ${filePath}`);
    }
  }
  return filePath;
}
