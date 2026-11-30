import type { CoreEvent, CoreStatus, MmBridge, RequestOptions } from './types';

async function httpRequest<T>(path: string, init?: RequestOptions): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body != null ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  });

  if (!response.ok) {
    throw new Error(`Core ${response.status}: ${await response.text()}`);
  }

  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

function httpBridge(): MmBridge {
  return {
    request: httpRequest,
    async status() {
      const health = await httpRequest<{
        ok?: boolean;
        port?: number;
        data_dir?: string;
      }>('/health');

      return {
        state: health.ok ? 'ready' : 'error',
        port: Number(health.port ?? 0),
        pid: null,
        dataDir: String(health.data_dir ?? ''),
        restarts: 0,
      };
    },
    onEvent(callback) {
      if (typeof EventSource === 'undefined') return () => {};
      const source = new EventSource('/api/v1/events/stream');
      source.onmessage = (event) => {
        try {
          callback(JSON.parse(event.data) as CoreEvent);
        } catch {
          // Ignore malformed events.
        }
      };
      return () => source.close();
    },
  };
}

export function getBridge(): MmBridge {
  if (typeof window !== 'undefined' && window.mmApi) return window.mmApi;
  return httpBridge();
}

export function apiFetch<T>(path: string, init?: RequestOptions): Promise<T> {
  return getBridge().request<T>(path, init);
}

export function getCoreConfig(): Promise<CoreStatus> {
  return getBridge().status();
}

export function subscribeEvents(callback: (event: CoreEvent) => void): () => void {
  return getBridge().onEvent(callback);
}
