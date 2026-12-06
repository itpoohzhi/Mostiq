import type { CoreEvent, CoreStatus, MmBridge, RequestOptions } from './types';
import type { IndexProgress } from './realtimeTypes';

async function httpRequest<T>(path: string, init?: RequestOptions): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body != null ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
    signal: init?.signal,
  });

  if (!response.ok) {
    throw new Error(`Core ${response.status}: ${await response.text()}`);
  }

  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

// Паритет с packages/mostiq-core/src/server.js (SSE_EVENT_TYPES): тот же набор и порядок; проверяет sse-event-types.test.ts.
export const SSE_EVENT_TYPES = [
  'hello', 'search.visited', 'passport.updated', 'passport.enriched', 'triage.updated',
  'mute.created', 'mute.undone', 'settings.updated', 'ui.settings.updated', 'ui.workspace.updated',
  'notification.created', 'notification.action', 'posts.created', 'thread_updated', 'threads.updated', 'channels.updated',
  'reaction.updated', 'channel_viewed', 'mm.realtime.status', 'mm.session.updated', 'mm.synced', 'core.ready',
  'pins.changed', 'crt.updated', 'crt.refreshed', 'llm.status', 'indexer.status', 'index.progress', 'chat.updated',
] as const;

const sseListeners = new Set<(event: CoreEvent) => void>();
let sharedSse: EventSource | null = null;

function dispatchSse(rawData: string, eventType?: string): void {
  try {
    const parsed = JSON.parse(rawData) as Record<string, unknown>;
    const type = typeof parsed.type === 'string' ? parsed.type : (eventType ?? 'message');
    const ev = { ...parsed, type } as CoreEvent;
    for (const cb of [...sseListeners]) cb(ev);
  } catch {
    // Ignore malformed events.
  }
}

function subscribeSharedSse(callback: (event: CoreEvent) => void): () => void {
  if (typeof EventSource === 'undefined') return () => {};
  sseListeners.add(callback);
  if (!sharedSse) {
    const source = new EventSource('/api/v1/events/stream');
    source.onmessage = (event) => dispatchSse(event.data);
    for (const t of SSE_EVENT_TYPES) {
      source.addEventListener(t, (event) => dispatchSse((event as MessageEvent<string>).data, t));
    }
    sharedSse = source;
  }
  return () => {
    sseListeners.delete(callback);
    if (sseListeners.size === 0 && sharedSse) {
      sharedSse.close();
      sharedSse = null;
    }
  };
}

function httpBridge(): MmBridge {
  return {
    request: httpRequest,
    async status() {
      const health = await httpRequest<{
        ok?: boolean;
        port?: number;
        data_dir?: string;
        index_progress?: IndexProgress | null;
      }>('/health');

      return {
        state: health.ok ? 'ready' : 'error',
        port: Number(health.port ?? 0),
        pid: null,
        dataDir: String(health.data_dir ?? ''),
        restarts: 0,
        index_progress: health.index_progress ?? null,
      };
    },
    onEvent: subscribeSharedSse,
  };
}

export function getBridge(): MmBridge {
  if (typeof window !== 'undefined' && window.mmApi) return window.mmApi;
  return httpBridge();
}

const abortError = (): DOMException => new DOMException('Aborted', 'AbortError');

function newRequestId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** AbortSignal не пересекает contextBridge: в Main уходит requestId, а abort превращается в mmApi.cancelRequest(requestId). */
function bridgeRequestWithSignal<T>(bridge: MmBridge, path: string, init: RequestOptions & { signal: AbortSignal }): Promise<T> {
  const { signal, ...rest } = init;
  if (signal.aborted) return Promise.reject(abortError());
  const requestId = newRequestId();
  const cancel = (bridge as MmBridge & { cancelRequest?: (id: string) => unknown }).cancelRequest;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      try { void Promise.resolve(cancel?.call(bridge, requestId)).catch(() => {}); } catch { /* отмена best-effort */ }
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    bridge.request<T>(path, { ...rest, requestId } as RequestOptions).then(resolve, (err: unknown) => reject(signal.aborted ? abortError() : err))
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function apiFetch<T>(path: string, init?: RequestOptions): Promise<T> {
  const bridge = getBridge();
  const mmApi = typeof window !== 'undefined' ? window.mmApi : undefined;
  if (init?.signal && mmApi && bridge === mmApi) return bridgeRequestWithSignal<T>(bridge, path, { ...init, signal: init.signal });
  return bridge.request<T>(path, init);
}

export function getCoreConfig(): Promise<CoreStatus> {
  return getBridge().status();
}

export function subscribeEvents(callback: (event: CoreEvent) => void): () => void {
  return getBridge().onEvent(callback);
}
