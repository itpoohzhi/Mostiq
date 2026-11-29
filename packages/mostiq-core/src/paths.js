// Пути данных. Жёсткий инвариант: запись только внутри MM_CLIENT_DATA_DIR, nunca в Google Drive.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { str, fail } from './util.js';

export const DEFAULT_TRACK = 'mostiq';
const DRIVE_MARKERS = ['мой диск', 'my drive', 'googledrive', 'google drive'];

export function expandHome(p) {
  const s = str(p);
  if (s === '~') return homedir();
  if (s.startsWith('~/')) return path.join(homedir(), s.slice(2));
  return s;
}

export function resolveDataDir(env = process.env) {
  const raw = str(env.MM_CLIENT_DATA_DIR).trim();
  if (raw) return path.resolve(expandHome(raw));
  const track = str(env.MM_TRACK, DEFAULT_TRACK).trim() || DEFAULT_TRACK;
  return path.join(homedir(), 'work', 'mm-client-data', track);
}

export function resolveIndexPath(env = process.env) {
  const raw = str(env.MM_INDEX_DIR).trim();
  return raw ? path.resolve(expandHome(raw)) : path.join(homedir(), 'work', 'mm-index');
}

export function isDrivePath(target) {
  const abs = path.resolve(expandHome(str(target))).toLowerCase();
  return DRIVE_MARKERS.some((marker) => abs.includes(marker));
}

export function assertWritablePath(target, dataDir) {
  const abs = path.resolve(expandHome(str(target)));
  if (isDrivePath(abs)) {
    throw fail(400, 'DRIVE_WRITE_FORBIDDEN', `Запись в Google Drive запрещена: ${abs}`);
  }
  const root = path.resolve(expandHome(str(dataDir)));
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw fail(400, 'DATA_DIR_ESCAPE', `Путь вне MM_CLIENT_DATA_DIR: ${abs}`);
  }
  return abs;
}

export function ensureDataDir(env = process.env) {
  const dir = resolveDataDir(env);
  if (isDrivePath(dir)) {
    throw fail(400, 'DRIVE_WRITE_FORBIDDEN', `MM_CLIENT_DATA_DIR не может быть в Drive: ${dir}`);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export function ensureServerToken(dataDir, env = process.env) {
  const file = assertWritablePath(path.join(dataDir, 'server-token'), dataDir);
  const fromEnv = str(env.MM_CLIENT_TOKEN).trim();
  if (fromEnv) {
    writeFileSync(file, `${fromEnv}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
    return { token: fromEnv, file };
  }
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing) {
      chmodSync(file, 0o600);
      return { token: existing, file };
    }
  }
  const token = randomBytes(24).toString('hex');
  writeFileSync(file, `${token}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return { token, file };
}
