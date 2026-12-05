// LRU-кэш ObjectURL для аватаров пользователей и иконок вебхуков с refcount и negative TTL.

export interface AvatarCacheOptions {
  fetchBlob: (key: string) => Promise<Blob | null>;
  maxEntries?: number;
  maxBytes?: number;
  negativeTtlMs?: number;
  now?: () => number;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
}

interface CacheEntry {
  objectUrl: string;
  bytes: number;
  refCount: number;
}

export function makeAvatarCacheKey(userId: string, lastPictureUpdate: number | string = 0): string {
  return `avatar:${String(userId)}:${String(lastPictureUpdate ?? 0)}`;
}

export function makeIconCacheKey(httpsUrl: string): string {
  return `icon:${String(httpsUrl)}`;
}

export interface AvatarCache {
  acquire: (key: string) => Promise<string | null>;
  release: (key: string) => void;
  clear: () => void;
  size: () => number;
  totalBytes: () => number;
  refCountOf: (key: string) => number;
}

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_NEGATIVE_TTL_MS = 60_000;

export function createAvatarCache(options: AvatarCacheOptions): AvatarCache {
  const {
    fetchBlob,
    maxEntries = DEFAULT_MAX_ENTRIES,
    maxBytes = DEFAULT_MAX_BYTES,
    negativeTtlMs = DEFAULT_NEGATIVE_TTL_MS,
    now = () => Date.now(),
    createObjectURL = (blob: Blob) => URL.createObjectURL(blob),
    revokeObjectURL = (url: string) => URL.revokeObjectURL(url),
  } = options;

  const entries = new Map<string, CacheEntry>();
  const negative = new Map<string, number>();
  const inFlight = new Map<string, { promise: Promise<string | null>; waiters: number }>();
  let bytesTotal = 0;

  function touchLru(key: string, entry: CacheEntry) {
    entries.delete(key);
    entries.set(key, entry);
  }

  function evictIfNeeded() {
    while (entries.size > maxEntries || bytesTotal > maxBytes) {
      let victimKey: string | null = null;
      let victim: CacheEntry | null = null;
      for (const [k, v] of entries.entries()) {
        if (v.refCount === 0) {
          victimKey = k;
          victim = v;
          break;
        }
      }
      if (!victimKey || !victim) break;
      entries.delete(victimKey);
      bytesTotal = Math.max(0, bytesTotal - victim.bytes);
      revokeObjectURL(victim.objectUrl);
    }
  }

  async function acquire(key: string): Promise<string | null> {
    if (!key) return null;
    const existing = entries.get(key);
    if (existing) {
      existing.refCount += 1;
      touchLru(key, existing);
      return existing.objectUrl;
    }

    const negTs = negative.get(key);
    if (negTs !== undefined) {
      if (now() - negTs < negativeTtlMs) return null;
      negative.delete(key);
    }

    const pending = inFlight.get(key);
    if (pending) {
      pending.waiters += 1;
      return pending.promise;
    }

    const flight = {
      waiters: 1,
      promise: null as unknown as Promise<string | null>,
    };
    flight.promise = (async (): Promise<string | null> => {
      try {
        const blob = await fetchBlob(key);
        if (!blob) {
          negative.set(key, now());
          return null;
        }
        const objectUrl = createObjectURL(blob);
        const bytes = Number.isFinite(blob.size) ? Math.max(0, blob.size) : 0;
        const entry: CacheEntry = { objectUrl, bytes, refCount: flight.waiters };
        entries.set(key, entry);
        bytesTotal += bytes;
        evictIfNeeded();
        return objectUrl;
      } catch {
        negative.set(key, now());
        return null;
      } finally {
        inFlight.delete(key);
      }
    })();

    inFlight.set(key, flight);
    return flight.promise;
  }

  function release(key: string) {
    const entry = entries.get(key);
    if (!entry) return;
    if (entry.refCount > 0) entry.refCount -= 1;
    evictIfNeeded();
  }

  function clear() {
    for (const entry of entries.values()) {
      revokeObjectURL(entry.objectUrl);
    }
    entries.clear();
    negative.clear();
    bytesTotal = 0;
  }

  return {
    acquire,
    release,
    clear,
    size: () => entries.size,
    totalBytes: () => bytesTotal,
    refCountOf: (key: string) => entries.get(key)?.refCount ?? 0,
  };
}
