import { BUILTIN_EMOJI_UNICODE, canonicalEmojiName, QUICK_REACTION_NAMES } from './shortcodeMap';

export const FALLBACK_TOP8: readonly string[] = Object.freeze([...QUICK_REACTION_NAMES]);
const REQUIRED_REACTIONS = ['salute', '100', '146'] as const;
export const TOP_REACTIONS_CACHE_KEY = 'mostiq.quickReactions.v1';
export const TOP_REACTIONS_TTL_MS = 24 * 60 * 60 * 1000;
export const TOP_REACTIONS_URL = '/api/v1/reactions/top?limit=8';

interface TopCache { ts: number; scope: string; names: string[] }
let cacheGeneration = 0;

export function invalidateTopReactionsCache(): void {
  cacheGeneration += 1;
  try {
    window.localStorage.removeItem(TOP_REACTIONS_CACHE_KEY);
  } catch { /* Cache is optional. */ }
}

function sourceEntries(input: unknown): unknown[] {
  if (Array.isArray(input)) return input;
  if (!input || typeof input !== 'object') return [];
  const record = input as Record<string, unknown>;
  for (const key of ['reactions', 'items', 'top', 'names']) {
    if (Array.isArray(record[key])) return record[key] as unknown[];
  }
  return [];
}

function entryName(entry: unknown): string {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return '';
  const record = entry as Record<string, unknown>;
  const value = record.emoji_name ?? record.emojiName ?? record.name ?? record.id;
  return typeof value === 'string' ? value : '';
}

export function mergeTopReactions(input: unknown): string[] {
  const result: string[] = [];
  for (const entry of [...sourceEntries(input), ...FALLBACK_TOP8]) {
    const name = canonicalEmojiName(entryName(entry));
    if (!name || !BUILTIN_EMOJI_UNICODE[name] || result.includes(name)) continue;
    result.push(name);
    if (result.length === 8) break;
  }
  const missing = REQUIRED_REACTIONS.filter((name) => !result.includes(name));
  // Сохраняем порядок сервера, резервируя места для обязательных реакций.
  const retained = [...result];
  for (let index = retained.length - 1; retained.length > FALLBACK_TOP8.length - missing.length; index -= 1) {
    if (!REQUIRED_REACTIONS.some((name) => name === retained[index])) retained.splice(index, 1);
  }
  return [...retained, ...missing];
}

function readCache(cacheScope: string): TopCache | null {
  try {
    const raw = window.localStorage.getItem(TOP_REACTIONS_CACHE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, unknown>;
    const ts = typeof value.ts === 'number' ? value.ts : typeof value.timestamp === 'number' ? value.timestamp : 0;
    const scope = typeof value.scope === 'string' ? value.scope : '';
    if (scope !== cacheScope || !Array.isArray(value.names)) return null;
    return { ts, scope, names: mergeTopReactions(value.names) };
  } catch { return null; }
}

function writeCache(names: readonly string[], scope: string): void {
  try {
    window.localStorage.setItem(TOP_REACTIONS_CACHE_KEY, JSON.stringify({ ts: Date.now(), scope, names }));
  } catch { /* Cache is optional. */ }
}

export async function loadTopReactions(fetcher?: typeof fetch, cacheScope = ''): Promise<readonly string[]> {
  const generation = cacheGeneration;
  const cached = typeof window === 'undefined' ? null : readCache(cacheScope);
  if (cached && Date.now() - cached.ts < TOP_REACTIONS_TTL_MS) return cached.names;
  const request = fetcher ?? (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  if (!request) return cached?.names ?? FALLBACK_TOP8;
  try {
    const response = await request(TOP_REACTIONS_URL);
    if (!response.ok) throw new Error(`Top reactions request failed: ${response.status}`);
    const names = mergeTopReactions(await response.json());
    if (generation === cacheGeneration) writeCache(names, cacheScope);
    return names;
  } catch {
    return cached?.names ?? FALLBACK_TOP8;
  }
}

export const fetchTopReactions = loadTopReactions;
