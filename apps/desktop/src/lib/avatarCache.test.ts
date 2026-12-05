import { describe, expect, it, vi } from 'vitest';
import { createAvatarCache, makeAvatarCacheKey, makeIconCacheKey } from './avatarCache';

function makeBlob(sizeBytes: number): Blob {
  return new Blob([new Uint8Array(sizeBytes)], { type: 'image/png' });
}

describe('avatarCache (C-08)', () => {
  it('deduplicates concurrent acquire calls and tracks refCount accurately', async () => {
    let seq = 0;
    const revoked: string[] = [];
    const fetchBlob = vi.fn(async () => makeBlob(100));
    const cache = createAvatarCache({
      fetchBlob,
      createObjectURL: () => `blob:test/${++seq}`,
      revokeObjectURL: (u) => revoked.push(u),
    });

    const key = makeAvatarCacheKey('u1', 12345);
    expect(key).toBe('avatar:u1:12345');
    expect(makeIconCacheKey('https://cdn.example.com/a.png')).toBe('icon:https://cdn.example.com/a.png');

    const [u1, u2] = await Promise.all([cache.acquire(key), cache.acquire(key)]);
    expect(u1).toBe('blob:test/1');
    expect(u2).toBe('blob:test/1');
    expect(fetchBlob).toHaveBeenCalledTimes(1);
    expect(cache.refCountOf(key)).toBe(2);

    cache.release(key);
    expect(cache.refCountOf(key)).toBe(1);
    cache.release(key);
    expect(cache.refCountOf(key)).toBe(0);

    cache.clear();
    expect(revoked).toEqual(['blob:test/1']);
    expect(cache.size()).toBe(0);
  });

  it('evicts only refCount===0 entries by LRU on maxEntries or maxBytes and revokes ObjectURL', async () => {
    let seq = 0;
    const revoked: string[] = [];
    const cache = createAvatarCache({
      fetchBlob: async () => makeBlob(60),
      maxEntries: 2,
      maxBytes: 120,
      createObjectURL: () => `blob:test/${++seq}`,
      revokeObjectURL: (u) => revoked.push(u),
    });

    await cache.acquire('avatar:u1:1'); // ref=1 (held)
    await cache.acquire('avatar:u2:1');
    cache.release('avatar:u2:1');       // ref=0 (evictable)
    await cache.acquire('avatar:u3:1'); // triggers eviction -> u2 evicted, u1 kept

    expect(revoked).toEqual(['blob:test/2']);
    expect(cache.size()).toBe(2);
    expect(cache.refCountOf('avatar:u1:1')).toBe(1);
    expect(cache.refCountOf('avatar:u3:1')).toBe(1);
  });

  it('caches failures/null for negativeTtlMs and retries after TTL expires', async () => {
    let clock = 1000;
    const fetchBlob = vi.fn(async () => null as Blob | null);
    const cache = createAvatarCache({
      fetchBlob,
      negativeTtlMs: 60_000,
      now: () => clock,
      createObjectURL: () => 'blob:ok',
      revokeObjectURL: () => {},
    });

    expect(await cache.acquire('avatar:missing:0')).toBeNull();
    expect(await cache.acquire('avatar:missing:0')).toBeNull();
    expect(fetchBlob).toHaveBeenCalledTimes(1);

    clock += 60_001;
    fetchBlob.mockResolvedValueOnce(makeBlob(16));
    expect(await cache.acquire('avatar:missing:0')).toBe('blob:ok');
    expect(fetchBlob).toHaveBeenCalledTimes(2);
  });
});
