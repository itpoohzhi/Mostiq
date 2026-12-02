import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { createEventStream, parseEventFrame } from '../../electron/ipc.mjs';

const exposed = new Map<string, unknown>();
const listeners = new Map<string, (_event: unknown, payload: unknown) => void>();

const electronStub = {
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => exposed.set(name, api),
  },
  ipcRenderer: {
    on: (channel: string, listener: (_event: unknown, payload: unknown) => void) => {
      listeners.set(channel, listener);
    },
    removeListener: (channel: string) => listeners.delete(channel),
  },
};

const preloadPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../electron/preload.cjs');
const preloadCode = readFileSync(preloadPath, 'utf8');
const preloadMod = { exports: {} };
new Function('require', 'module', 'exports', preloadCode)(
  (id: string) => {
    if (id === 'electron') return electronStub;
    throw new Error(`Unexpected require: ${id}`);
  },
  preloadMod,
  preloadMod.exports,
);

describe('Core SSE (OPEN-13b)', () => {
  it('подключается к /api/v1/events/stream только с Bearer-заголовком', async () => {
    const fetchImpl = vi.fn();
    fetchImpl.mockResolvedValue({
      ok: true,
      status: 200,
      body: { getReader: () => ({ read: () => new Promise(() => {}) }) },
    });
    const stream = createEventStream({
      baseUrl: 'http://127.0.0.1:8787',
      getToken: () => 'secret',
      onEvent: vi.fn(),
      onOpen: vi.fn(),
      fetchImpl,
    });

    stream.start();
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    stream.stop();

    const [url, init] = fetchImpl.mock.calls[0] as [
      string,
      { headers: Record<string, string>; signal: AbortSignal },
    ];
    expect(url).toBe('http://127.0.0.1:8787/api/v1/events/stream');
    expect(new URL(url).search).toBe('');
    expect(url).not.toContain('?token=');
    expect(init.headers).toEqual({
      Accept: 'text/event-stream',
      Authorization: 'Bearer secret',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each(['ui_v2', 'ui'])('сохраняет settings.updated со scope=%s', (scope) => {
    const payload = {
      type: 'settings.updated',
      scope,
      settings: { theme: 'dark', density: 'compact' },
    };
    expect(parseEventFrame({
      event: 'settings.updated',
      data: JSON.stringify(payload),
    })).toEqual(payload);
  });

  it.each(['ui_v2', 'ui'])('preload передаёт core:event со scope=%s без фильтрации', (scope) => {
    const api = exposed.get('mostiq') as {
      onCoreEvent: (callback: (payload: unknown) => void) => () => void;
    };
    const callback = vi.fn();
    const payload = { type: 'settings.updated', scope, settings: { theme: 'light' } };
    const unsubscribe = api.onCoreEvent(callback);
    const listener = listeners.get('mm:event');

    expect(listener).toBeDefined();
    listener!({}, payload);
    expect(callback).toHaveBeenCalledWith(payload);
    expect(callback.mock.calls[0][0]).toBe(payload);

    unsubscribe();
    expect(listeners.has('mm:event')).toBe(false);
  });

  it('httpBridge переиспользует один EventSource для 6 подписчиков и доставляет именованные SSE события', async () => {
    const { subscribeEvents } = await import('../api/client');
    const created: Array<{ addEventListener: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; handlers: Map<string, (e: { data: string }) => void> }> = [];
    class FakeEs {
      onmessage: ((e: { data: string }) => void) | null = null;
      handlers = new Map<string, (e: { data: string }) => void>();
      addEventListener = vi.fn((name: string, fn: (e: { data: string }) => void) => { this.handlers.set(name, fn); });
      close = vi.fn();
      constructor(_url: string) { created.push(this); }
    }
    vi.stubGlobal('EventSource', FakeEs as unknown as typeof EventSource);
    const seen: unknown[][] = [[], [], [], [], [], []];
    const unsubs = seen.map((bucket) => subscribeEvents((ev) => bucket.push(ev)));
    expect(created).toHaveLength(1);
    created[0].handlers.get('indexer.status')?.({ data: JSON.stringify({ phase: 'idle', pages: 4 }) });
    for (const bucket of seen) expect(bucket).toEqual([{ type: 'indexer.status', phase: 'idle', pages: 4 }]);
    for (let i = 0; i < 5; i += 1) unsubs[i]();
    expect(created[0].close).not.toHaveBeenCalled();
    unsubs[5]();
    expect(created[0].close).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
