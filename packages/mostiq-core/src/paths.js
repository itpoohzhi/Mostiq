// Пути данных. Жёсткий инвариант: запись только внутри MM_CLIENT_DATA_DIR, никогда в Google Drive.
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { expandHome, isDrivePathCanonical, assertWritablePathStrict } from './path-containment.js';
import { str, fail } from './util.js';

export const DEFAULT_TRACK = 'mostiq';
export { expandHome };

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
  return isDrivePathCanonical(target);
}

export function assertWritablePath(target, dataDir) {
  assertWritablePathStrict(target, dataDir);
  return path.resolve(expandHome(str(target)));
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
