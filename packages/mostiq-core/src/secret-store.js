import {
  chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { assertWritablePath } from './paths.js';
import { str } from './util.js';

function secretPath(dataDir, name = 'llm-token') {
  const dir = str(dataDir);
  const file = assertWritablePath(path.join(dir, str(name, 'llm-token')), dir);
  return { dir, file };
}

function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

export function readSecretFile(dataDir, name) {
  const { file } = secretPath(dataDir, name);
  if (!existsSync(file)) return '';
  chmodSync(file, 0o600);
  return readFileSync(file, 'utf8').trim();
}

export function writeSecretFile(dataDir, name, token) {
  const { dir, file } = secretPath(dataDir, name);
  ensureDir(dir);
  const value = str(token).trim();
  if (!value) throw new Error(`Secret ${name} must not be empty`);
  writeFileSync(file, `${value}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return { has_token: true };
}

export function deleteSecretFile(dataDir, name) {
  const { file } = secretPath(dataDir, name);
  if (existsSync(file)) unlinkSync(file);
  return { has_token: false };
}

export function hasSecretFile(dataDir, name) {
  const { file } = secretPath(dataDir, name);
  return existsSync(file) && !!readSecretFile(dataDir, name);
}

export function readLlmToken(dataDir) { return readSecretFile(dataDir, 'llm-token'); }
export function writeLlmToken(dataDir, token) { return writeSecretFile(dataDir, 'llm-token', token); }
export function deleteLlmToken(dataDir) { return deleteSecretFile(dataDir, 'llm-token'); }
export function hasLlmToken(dataDir) { return hasSecretFile(dataDir, 'llm-token'); }
