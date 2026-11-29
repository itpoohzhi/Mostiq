import {
  chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { assertWritablePath } from './paths.js';
import { str } from './util.js';

function tokenPath(dataDir) {
  const dir = str(dataDir);
  const file = assertWritablePath(path.join(dir, 'llm-token'), dir);
  return { dir, file };
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function readLlmToken(dataDir) {
  const { file } = tokenPath(dataDir);
  if (!existsSync(file)) return '';
  chmodSync(file, 0o600);
  return readFileSync(file, 'utf8').trim();
}

export function writeLlmToken(dataDir, token) {
  const { dir, file } = tokenPath(dataDir);
  ensureDir(dir);
  const value = str(token).trim();
  if (!value) throw new Error('LLM token must not be empty');
  writeFileSync(file, `${value}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return { has_token: true };
}

export function deleteLlmToken(dataDir) {
  const { file } = tokenPath(dataDir);
  if (existsSync(file)) unlinkSync(file);
  return { has_token: false };
}

export function hasLlmToken(dataDir) {
  const { file } = tokenPath(dataDir);
  return existsSync(file) && !!readLlmToken(dataDir);
}
