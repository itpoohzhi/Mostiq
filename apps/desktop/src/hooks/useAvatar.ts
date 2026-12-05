import { useEffect, useState } from 'react';
import { getAvatarUrl } from '../api/presence';
import { createAvatarCache, makeAvatarCacheKey, makeIconCacheKey } from '../lib/avatarCache';

function requestUrlFromKey(key: string): string | null {
  if (key.startsWith('avatar:')) {
    const parts = key.split(':');
    const userId = parts[1] ?? '';
    return userId ? getAvatarUrl(userId) : null;
  }
  if (key.startsWith('icon:')) {
    const raw = key.slice('icon:'.length);
    return raw.startsWith('https://') ? `/api/media/proxy-icon?url=${encodeURIComponent(raw)}` : null;
  }
  return null;
}

function base64ToBlob(base64: string, contentType: string): Blob {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: contentType });
}

const sharedMediaCache = createAvatarCache({
  fetchBlob: async (key: string) => {
    const url = requestUrlFromKey(key);
    if (!url) return null;
    const bridge = (globalThis as { mmApi?: { requestBinary?: (path: string) => Promise<{ ok?: boolean; contentType?: string; base64?: string }> } }).mmApi;
    if (bridge?.requestBinary && url.startsWith('/api/')) {
      const corePath = url.slice('/api'.length);
      const res = await bridge.requestBinary(corePath);
      const ct = res?.contentType ?? '';
      if (!res?.ok || !res.base64 || !ct.startsWith('image/') || ct.includes('svg')) return null;
      return base64ToBlob(res.base64, ct);
    }
    const res = await fetch(url, { method: 'GET' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.startsWith('image/') || contentType.includes('svg')) return null;
    return await res.blob();
  },
});

export interface MediaAssetState {
  url: string | null;
  loading: boolean;
  error: boolean;
}

function useCachedMedia(key: string | null): MediaAssetState {
  const [state, setState] = useState<MediaAssetState>(() => ({
    url: null,
    loading: Boolean(key),
    error: false,
  }));

  useEffect(() => {
    if (!key) {
      setState({ url: null, loading: false, error: false });
      return;
    }
    let active = true;
    setState({ url: null, loading: true, error: false });
    void sharedMediaCache.acquire(key).then(
      (url) => {
        if (!active) return;
        setState({ url, loading: false, error: url === null });
      },
      () => {
        if (!active) return;
        setState({ url: null, loading: false, error: true });
      },
    );
    return () => {
      active = false;
      sharedMediaCache.release(key);
    };
  }, [key]);

  return state;
}

export function useAvatar(userId: string | undefined): MediaAssetState {
  const id = (userId ?? '').trim();
  const key = id ? makeAvatarCacheKey(id) : null;
  return useCachedMedia(key);
}

export function useProxyIcon(rawUrl: string | undefined): MediaAssetState {
  const clean = (rawUrl ?? '').trim();
  const key = clean.startsWith('https://') ? makeIconCacheKey(clean) : null;
  return useCachedMedia(key);
}

export function resetAvatarHookCacheForTests(): void {
  sharedMediaCache.clear();
}
