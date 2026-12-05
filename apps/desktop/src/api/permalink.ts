import { useEffect, useState, useSyncExternalStore } from 'react';
import { apiFetch, subscribeEvents } from './client';
import type { MmBridge, PostReactionSummary } from './types';
import { tokenizeRichMessage } from '../lib/messageRichTokens';

export interface PermalinkPreviewFile {
  id: string; name: string; mime_type: string; size: number; width: number; height: number; is_image: boolean;
}
export interface PermalinkPreviewPost {
  id: string; channel_id: string; channel_name: string; channel_display_name: string;
  user_id: string; author_name: string; author_username: string; create_at: number;
  message: string; file_ids: string[]; files: PermalinkPreviewFile[];
  reactions: PostReactionSummary[]; props?: Record<string, unknown>;
}
export interface PermalinkTarget { postId: string; href: string; }

const SAFE_MM_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const PERMALINK_PATH_RE = /\/(?:_redirect\/)?pl\/([A-Za-z0-9_-]{4,64})(?:$|[/?#])/i;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const previewCache = new Map<string, PermalinkPreviewPost | null>(), inflightPreview = new Map<string, Promise<PermalinkPreviewPost | null>>();
const thumbnailCache = new Map<string, { url: string; refs: number }>(), inflightThumb = new Map<string, Promise<string | null>>();
const epochListeners = new Set<() => void>();
let cacheEpoch = 0, unsubSession: (() => void) | null = null, subscribedBridge: MmBridge | 'http' | null = null;

function extractPostIdFromHref(href: string): string | null {
  try {
    const m = new URL(href).pathname.match(PERMALINK_PATH_RE);
    return m && SAFE_MM_ID_RE.test(m[1]) ? m[1] : null;
  } catch { return null; }
}

/** Извлекает до `max` уникальных ссылок Mattermost `/pl/<postId>` вне inline code. */
export function extractPermalinkTargets(text: string, max = 3): PermalinkTarget[] {
  if (!text || max <= 0 || !text.includes('/pl/')) return [];
  const seen = new Set<string>(), out: PermalinkTarget[] = [];
  for (const token of tokenizeRichMessage(text)) {
    if (token.kind !== 'link') continue;
    const rawId = token.mmPostId && SAFE_MM_ID_RE.test(token.mmPostId) ? token.mmPostId : extractPostIdFromHref(token.href);
    if (!rawId || seen.has(rawId)) continue;
    seen.add(rawId);
    out.push({ postId: rawId, href: token.href });
    if (out.length >= max) break;
  }
  return out;
}

export function getPermalinkCacheEpoch(): number { return cacheEpoch; }
export function resetPermalinkCache(): void {
  cacheEpoch += 1;
  previewCache.clear(); inflightPreview.clear(); inflightThumb.clear();
  for (const entry of thumbnailCache.values()) { try { URL.revokeObjectURL(entry.url); } catch { /* ignore */ } }
  thumbnailCache.clear();
  for (const fn of [...epochListeners]) fn();
}

/** Подписывает сброс кэша превью и миниатюр на смену MM-сессии и перезапуск ядра. */
export function ensurePermalinkSessionSync(): void {
  if (typeof window === 'undefined') return;
  const currentBridge: MmBridge | 'http' = window.mmApi ?? 'http';
  if (unsubSession && subscribedBridge === currentBridge) return;
  unsubSession?.(); unsubSession = null; subscribedBridge = currentBridge;
  try {
    unsubSession = subscribeEvents((ev) => {
      if (ev?.type === 'mm.session.updated' || ev?.type === 'core.ready') resetPermalinkCache();
    });
  } catch { unsubSession = null; }
}

export function subscribePermalinkCacheEpoch(listener: () => void): () => void {
  ensurePermalinkSessionSync(); epochListeners.add(listener);
  return () => { epochListeners.delete(listener); };
}
export function usePermalinkCacheEpoch(): number {
  return useSyncExternalStore(subscribePermalinkCacheEpoch, getPermalinkCacheEpoch, () => 0);
}

export function fetchPermalinkPreview(postId: string): Promise<PermalinkPreviewPost | null> {
  ensurePermalinkSessionSync();
  if (!SAFE_MM_ID_RE.test(postId)) return Promise.resolve(null);
  if (previewCache.has(postId)) return Promise.resolve(previewCache.get(postId) ?? null);
  const existing = inflightPreview.get(postId);
  if (existing) return existing;
  const reqEpoch = cacheEpoch;
  const req = apiFetch<{ ok?: boolean; post?: PermalinkPreviewPost }>(`/posts/${encodeURIComponent(postId)}/preview`)
    .then((res) => {
      if (reqEpoch !== cacheEpoch) return null;
      const post = res?.post ?? null;
      previewCache.set(postId, post);
      return post;
    })
    .catch(() => { if (reqEpoch === cacheEpoch) previewCache.set(postId, null); return null; })
    .finally(() => { if (inflightPreview.get(postId) === req) inflightPreview.delete(postId); });
  inflightPreview.set(postId, req);
  return req;
}

function base64ToBlob(base64: string, contentType: string): Blob {
  const bin = atob(base64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: contentType });
}

async function fetchThumbnailObjectUrl(fileId: string): Promise<string | null> {
  const path = `/files/${encodeURIComponent(fileId)}/thumbnail`;
  const bridge = (globalThis as { mmApi?: MmBridge }).mmApi;
  if (bridge?.requestBinary) {
    const res = await bridge.requestBinary(path);
    const mime = (res?.contentType ?? '').split(';')[0].trim().toLowerCase();
    return res?.ok && res.base64 && ALLOWED_IMAGE_MIMES.has(mime) ? URL.createObjectURL(base64ToBlob(res.base64, mime)) : null;
  }
  const res = await fetch(`/api/v1${path}`, { method: 'GET' });
  const mime = res.ok ? (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() : '';
  return ALLOWED_IMAGE_MIMES.has(mime) ? URL.createObjectURL(await res.blob()) : null;
}

export async function acquireFileThumbnail(fileId: string): Promise<string | null> {
  ensurePermalinkSessionSync();
  if (!SAFE_MM_ID_RE.test(fileId)) return null;
  const cached = thumbnailCache.get(fileId);
  if (cached) { cached.refs += 1; return cached.url; }
  const reqEpoch = cacheEpoch;
  let req = inflightThumb.get(fileId);
  if (!req) {
    req = fetchThumbnailObjectUrl(fileId)
      .then((url) => {
        if (!url) return null;
        if (reqEpoch !== cacheEpoch) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } return null; }
        thumbnailCache.set(fileId, { url, refs: 0 });
        return url;
      })
      .catch(() => null)
      .finally(() => { if (inflightThumb.get(fileId) === req) inflightThumb.delete(fileId); });
    inflightThumb.set(fileId, req);
  }
  const url = await req;
  if (!url || reqEpoch !== cacheEpoch) return null;
  const entry = thumbnailCache.get(fileId);
  if (!entry) return null;
  entry.refs += 1;
  return entry.url;
}

export function releaseFileThumbnail(fileId: string): void {
  const entry = thumbnailCache.get(fileId);
  if (entry) entry.refs = Math.max(0, entry.refs - 1);
}

export function useFileThumbnail(fileId: string | null | undefined): string | null {
  const epoch = usePermalinkCacheEpoch();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!fileId) return;
    let active = true, acquired = false;
    void acquireFileThumbnail(fileId).then((next) => {
      if (!active) { if (next) releaseFileThumbnail(fileId); return; }
      if (next) acquired = true;
      setUrl(next);
    });
    return () => { active = false; if (acquired) releaseFileThumbnail(fileId); };
  }, [fileId, epoch]);
  return url;
}
