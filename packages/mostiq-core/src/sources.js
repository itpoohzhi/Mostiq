// Источники импорта: локальный SQLite-снапшот (RO), JSONL ~/work/mm-index, фикстуры.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { openReadOnlySnapshot } from './db.js';
import { str } from './util.js';

const COLLECTIONS = ['users', 'channels', 'posts', 'threads'];

export function readJsonlFile(file) {
  if (!existsSync(file)) return [];
  const out = [];
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const text = line.trim();
    if (!text) continue;
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object') out.push(value);
    } catch {
      // битая строка JSONL пропускается, импорт продолжается
    }
  }
  return out;
}

export function readIndexDir(dir) {
  const bundle = { users: [], channels: [], posts: [], threads: [] };
  if (!dir || !existsSync(dir)) return bundle;
  for (const name of COLLECTIONS) bundle[name] = readJsonlFile(path.join(dir, `${name}.jsonl`));
  const meFile = path.join(dir, 'me.json');
  if (existsSync(meFile)) {
    try {
      bundle.meId = str(JSON.parse(readFileSync(meFile, 'utf8')).id);
    } catch {
      bundle.meId = '';
    }
  }
  return bundle;
}

export function readSnapshot(file, { limit = 200000 } = {}) {
  const db = openReadOnlySnapshot(file);
  try {
    const names = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map((r) => r.name),
    );
    const bundle = { users: [], channels: [], posts: [], threads: [] };
    for (const name of COLLECTIONS) {
      if (names.has(name)) bundle[name] = db.prepare(`SELECT * FROM ${name} LIMIT ?`).all(limit);
    }
    return bundle;
  } finally {
    db.close();
  }
}

export function normalizeBundle(input = {}) {
  const bundle = { users: [], channels: [], posts: [], threads: [], meId: str(input.meId || input.me_id) };
  for (const name of COLLECTIONS) {
    const value = input[name];
    if (Array.isArray(value)) bundle[name] = value.filter((x) => x && typeof x === 'object');
    else if (value && typeof value === 'object') bundle[name] = Object.values(value).filter((x) => x && typeof x === 'object');
  }
  return bundle;
}
