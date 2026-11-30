// Общие утилиты: приведение типов, JSON, ошибки с HTTP-статусом.
import { randomBytes } from 'node:crypto';

export const nowMs = () => Date.now();

export function newId(prefix = 'id') {
  return `${prefix}_${randomBytes(9).toString('hex')}`;
}

export function str(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  return String(value);
}

export function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function boolInt(value) {
  if (typeof value === 'string') {
    return ['1', 'true', 'yes', 'y', 'on'].includes(value.toLowerCase()) ? 1 : 0;
  }
  return value ? 1 : 0;
}

export function lower(value) {
  return str(value).toLowerCase();
}

export function jsonText(value, fallback) {
  const v = value === undefined ? fallback : value;
  try {
    return JSON.stringify(v === undefined ? null : v);
  } catch {
    return JSON.stringify(fallback === undefined ? null : fallback);
  }
}

export function parseJson(text, fallback) {
  if (text === undefined || text === null || text === '') return fallback;
  if (typeof text === 'object') return text;
  try {
    const v = JSON.parse(text);
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

export function clampInt(value, min, max, fallback) {
  const n = Math.trunc(num(value, fallback));
  return Math.min(max, Math.max(min, n));
}

export function fail(status, code, message) {
  const err = new Error(message && code ? `[${code}] ${message}` : message || code);
  err.status = status;
  err.code = code;
  return err;
}

export function preview(text, len = 160) {
  const s = str(text).replace(/\s+/g, ' ').trim();
  return s.length > len ? `${s.slice(0, Math.max(1, len - 1))}…` : s;
}

export function toStringArray(value) {
  if (value === undefined || value === null) return [];
  const arr = Array.isArray(value) ? value : [value];
  return arr.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).filter((x) => x !== '');
}

export function uniq(values) {
  return [...new Set(values)];
}
