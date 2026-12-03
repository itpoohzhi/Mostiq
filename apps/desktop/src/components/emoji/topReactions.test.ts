// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FALLBACK_TOP8, invalidateTopReactionsCache, loadTopReactions, mergeTopReactions, TOP_REACTIONS_CACHE_KEY, TOP_REACTIONS_URL,
} from './topReactions';
import { resolveEmoji } from '../../lib/emojiResolve';

beforeEach(() => {
  const bag = new Map<string, string>();
  const storage = {
    getItem: (k: string) => bag.get(k) ?? null,
    setItem: (k: string, v: string) => { bag.set(k, String(v)); },
    removeItem: (k: string) => { bag.delete(k); },
    clear: () => { bag.clear(); },
  };
  vi.stubGlobal('localStorage', storage);
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
});

afterEach(() => { vi.restoreAllMocks(); });

describe('top reactions', () => {
  it('canonicalizes, deduplicates, filters unknown names, and always fills eight slots', () => {
    const names = mergeTopReactions(['thumbsup', '+1', 'heart', 'not-a-real-emoji', 'ship']);
    expect(names).toHaveLength(8);
    expect(names.slice(0, 3)).toEqual(['+1', 'heart', 'rocket']);
    expect(new Set(names).size).toBe(8);
    expect(mergeTopReactions(null)).toEqual([...FALLBACK_TOP8]);
  });

  it('scopes cache entries and supports explicit invalidation', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ['tada'] });
    const request = fetcher as unknown as typeof fetch;
    await loadTopReactions(request, 'account-a');
    await loadTopReactions(request, 'account-a');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await loadTopReactions(request, 'account-b');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(window.localStorage.getItem(TOP_REACTIONS_CACHE_KEY)! ).scope).toBe('account-b');
    invalidateTopReactionsCache();
    expect(window.localStorage.getItem(TOP_REACTIONS_CACHE_KEY)).toBeNull();
    await loadTopReactions(request, 'account-b');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('accepts legacy unscoped entries only for the default scope', async () => {
    window.localStorage.setItem(TOP_REACTIONS_CACHE_KEY, JSON.stringify({
      ts: Date.now(), names: ['heart'],
    }));
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ['tada'] });
    expect((await loadTopReactions(fetcher as unknown as typeof fetch))[0]).toBe('heart');
    expect(fetcher).not.toHaveBeenCalled();
    expect((await loadTopReactions(fetcher as unknown as typeof fetch, 'account-a'))[0]).toBe('tada');
  });

  it('does not repopulate the cache from a request invalidated while pending', async () => {
    let resolve!: (value: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>((done) => { resolve = done; }));
    const pending = loadTopReactions(fetcher as unknown as typeof fetch, 'account-a');
    invalidateTopReactionsCache();
    resolve({ ok: true, json: async () => ['heart'] } as Response);
    await pending;
    expect(window.localStorage.getItem(TOP_REACTIONS_CACHE_KEY)).toBeNull();
  });

  it('uses the endpoint and stores a fresh cache entry', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ reactions: [{ emoji_name: 'tada' }, { emoji_name: 'heart' }] }),
    });
    const names = await loadTopReactions(fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith(TOP_REACTIONS_URL);
    expect(names.slice(0, 2)).toEqual(['tada', 'heart']);
    expect(names).toHaveLength(8);
    expect(window.localStorage.getItem(TOP_REACTIONS_CACHE_KEY)).toBeTruthy();

    await loadTopReactions(fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

// UX v8 (red-фаза, Wave 0): корпоративные реакции :salute:, :100:, :146:.
describe('corporate reactions :salute: / :100: / :146:', () => {
  it('resolves :salute: and :100: to unicode glyphs', () => {
    expect(resolveEmoji(':salute:')).toMatchObject({ kind: 'glyph', char: '🫡' });
    expect(resolveEmoji(':100:')).toMatchObject({ kind: 'glyph', char: '💯' });
  });

  it('resolves :146: to the custom badge 146%', () => {
    expect(resolveEmoji(':146:')).toMatchObject({ kind: 'badge', text: '146%' });
  });

  it('keeps salute, 100 and 146 in the merged top list without dropping defaults', () => {
    const names = mergeTopReactions(['salute', '100', '146']);
    expect(names).toHaveLength(8);
    expect(names.slice(0, 3)).toEqual(['salute', '100', '146']);
    expect(new Set(names).size).toBe(8);
    expect(names).toEqual(expect.arrayContaining(['+1', 'heart']));
  });

  it('accepts colon-wrapped and aliased names from the endpoint', () => {
    const names = mergeTopReactions({ reactions: [{ emoji_name: ':salute:' }, { emoji_name: 'hundred' }, { emoji_name: '146' }] });
    expect(names.slice(0, 3)).toEqual(['salute', '100', '146']);
  });

  it('exposes the three reactions in the fallback list while keeping eight unique slots', () => {
    expect(FALLBACK_TOP8).toEqual(expect.arrayContaining(['salute', '100', '146']));
    expect(FALLBACK_TOP8).toHaveLength(8);
    expect(new Set(FALLBACK_TOP8).size).toBe(8);
    expect(FALLBACK_TOP8).toEqual(expect.arrayContaining(['+1', 'heart']));
  });
});
