import { describe, expect, it, vi } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Electron-бинарь в юнит-контуре не установлен: мокаем 'electron' до импорта .mjs-модулей Main.
vi.mock('electron', () => ({
  BrowserWindow: class {},
  Menu: { buildFromTemplate: () => ({ popup() {} }) },
  session: { fromPartition: () => ({}) },
  dialog: { showMessageBox: async () => ({ response: 0 }) },
}));

const security = await import('../../electron/security.mjs');
const ipc = await import('../../electron/ipc.mjs');
const { createCoreSupervisor } = await import('../../electron/core-process.mjs');
const { normalizeMmLoginUrl } = await import('../../electron/mm-auth.mjs');
const { seededDb } = await import('../../../../packages/mostiq-core/test/helpers.js');
const coreSend = await import('../../../../packages/mostiq-core/src/mm-send.js');

type IpcHandler = (ev: unknown, payload: unknown) => Promise<unknown> | unknown;
type FetchInit = { method?: string; headers?: Record<string, string>; body?: string };
type FetchCall = [string, FetchInit];
type DialogOptions = { buttons: string[]; message: string; detail: string; defaultId: number; cancelId: number };
const EV = { trusted: true };

function makeIpc(opts: { client: unknown; confirmSendDialog?: (o: DialogOptions) => Promise<{ response: number }>; sendIpcSecret?: string }) {
  const handlers = new Map<string, IpcHandler>();
  ipc.registerIpc({
    ipcMain: { handle: (ch: string, fn: IpcHandler) => handlers.set(ch, fn) },
    shell: { openExternal: vi.fn().mockResolvedValue(undefined) },
    client: opts.client, port: 8787, track: 'mostiq', dataDir: '/tmp/mm-test',
    getStatus: () => ({}), getAppInfo: () => ({}), showNotificationToast: vi.fn(),
    isTrustedSender: (ev: { trusted?: boolean }) => Boolean(ev?.trusted), openMmAuth: vi.fn(), clearMmAuth: vi.fn(),
    confirmSendDialog: opts.confirmSendDialog ? async (o: DialogOptions) => ({ checkboxChecked: false, ...(await opts.confirmSendDialog!(o)) }) : undefined,
    sendIpcSecret: opts.sendIpcSecret ?? '', env: {},
  });
  return handlers;
}

// Клиент Main -> fake loopback core поверх РЕАЛЬНОГО SQLite и mm-send.js (без сети в MM).
function makeCoreBridge(ctx: { db: unknown; dir: string }, env: Record<string, string>, mmFetch: (url: string, init: FetchInit) => Promise<unknown>) {
  const calls: { path: string; method: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
  return {
    calls,
    async request(pathname: string, init: { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> } = {}) {
      const body = init.body ?? {};
      const headers = init.headers ?? {};
      calls.push({ path: pathname, method: init.method ?? 'GET', body, headers });
      if (pathname === '/mm/send/prepare') return coreSend.prepareMmSend(ctx.db, body);
      const match = /^\/threads\/([^/]+)\/send$/.exec(pathname);
      if (match) {
        return coreSend.sendMmMessage(ctx.db, ctx.dir, { ...body, thread_id: decodeURIComponent(match[1]) }, {
          env, consentHeader: headers[security.SEND_CONSENT_HEADER] ?? '', fetchImpl: mmFetch,
        });
      }
      throw new Error(`unexpected core path: ${pathname}`);
    },
  };
}

function fakeMmFetch() {
  const calls: FetchCall[] = [];
  const impl = async (url: string, init: FetchInit = {}) => {
    calls.push([url, init]);
    const sent = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
    return { ok: true, status: 201, json: async () => ({ id: 'p_sent', create_at: 1_700_000_900_000, ...sent }) };
  };
  return { calls, impl };
}

function loadPreload() {
  const exposed = new Map<string, Record<string, (...args: unknown[]) => unknown>>();
  const invoke = vi.fn().mockResolvedValue({ ok: true });
  const preloadPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../electron/preload.cjs');
  const code = readFileSync(preloadPath, 'utf8');
  const stub = {
    contextBridge: { exposeInMainWorld: (name: string, api: Record<string, (...args: unknown[]) => unknown>) => exposed.set(name, api) },
    ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn() },
  };
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', code)((id: string) => {
    if (id === 'electron') return stub;
    throw new Error(`Unexpected require: ${id}`);
  }, mod, mod.exports);
  return { mostiq: exposed.get('mostiq')!, invoke };
}

describe('security.mjs: изоляция, loopback и эфемерный MM_SEND_IPC_SECRET', () => {
  it('webPreferences изолированы; корпоративный write из рендерера запрещён', () => {
    expect(security.WEB_PREFERENCES).toMatchObject({ contextIsolation: true, sandbox: true, nodeIntegration: false });
    expect(security.isCorporateWrite('https://mm.sberdevices.ru/api/v4/posts', 'POST')).toBe(true);
    expect(security.isCorporateWrite('https://mm.sberdevices.ru/api/v4/posts', 'GET')).toBe(false);
    expect(security.coreBaseUrl(8787)).toBe('http://127.0.0.1:8787');
  });

  it('buildCoreEnv генерирует эфемерный 32-байтный hex-секрет только для env Core', () => {
    const baseEnv = { PATH: '/usr/bin', MM_SEND_IPC_SECRET: 'stale-secret' };
    const env = security.buildCoreEnv({ dataDir: '/tmp/mm-x', port: 9000, baseEnv, token: 'tok' });
    expect(env.MM_SEND_IPC_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(env.MM_SEND_IPC_SECRET).not.toBe('stale-secret');
    expect(env).toMatchObject({ MM_CORE_HOST: '127.0.0.1', MM_MM_READONLY: '1', MM_CORE_API_TOKEN: 'tok' });
    expect(baseEnv.MM_SEND_IPC_SECRET).toBe('stale-secret'); // baseEnv не мутируется
    const other = security.buildCoreEnv({ dataDir: '/tmp/mm-x', baseEnv: {} });
    expect(other.MM_SEND_IPC_SECRET).not.toBe(env.MM_SEND_IPC_SECRET); // каждый запуск — новый секрет
    expect(security.buildCoreEnv({ dataDir: '/tmp/mm-x', baseEnv: {}, sendIpcSecret: 'fixed' }).MM_SEND_IPC_SECRET).toBe('fixed');
    const { mostiq, invoke } = loadPreload();
    void mostiq.getCoreConfig();
    expect(JSON.stringify(invoke.mock.calls)).not.toContain(env.MM_SEND_IPC_SECRET);
    expect(Object.keys(mostiq)).not.toContain('ipcRenderer');
  });

  it('loopback-изоляция: чужие порты/хосты отменяются, sanitizeApiRequest режет внешние URL', () => {
    expect(security.isLoopbackUrl('http://127.0.0.1:8787/api/v1/health')).toBe(true);
    expect(security.isLoopbackUrl('http://localhost:1234/v1', { allowedPorts: [8787] })).toBe(false);
    expect(security.isLoopbackUrl('https://mm.sberdevices.ru/api/v4/users')).toBe(false);
    const handler = security.createBeforeRequestHandler({ allowedPorts: [8787] });
    handler({ url: 'http://127.0.0.1:8787/api/v1/health' }, (res: { cancel: boolean }) => expect(res.cancel).toBe(false));
    handler({ url: 'http://127.0.0.1:9999/debug' }, (res: { cancel: boolean }) => expect(res.cancel).toBe(true));
    handler({ url: 'https://mm.sberdevices.ru/api/v4/posts' }, (res: { cancel: boolean }) => expect(res.cancel).toBe(true));
    expect(() => security.sanitizeApiRequest({ path: 'https://mm.sberdevices.ru/api/v4/posts' })).toThrow();
    expect(() => security.sanitizeApiRequest({ path: '/../../etc/passwd' })).toThrow();
    expect(security.sanitizeApiRequest({ path: '/inbox?tab=muted' })).toEqual({ path: '/inbox?tab=muted', method: 'GET', body: null });
    expect(() => normalizeMmLoginUrl('http://mm.sberdevices.ru')).toThrow();
    expect(normalizeMmLoginUrl('https://mm.sberdevices.ru/sberdevices/channels/town-square').origin).toBe('https://mm.sberdevices.ru');
  });

  it('данные только локально (не Google Drive), путь абсолютный', () => {
    expect(security.isCloudPath('/Users/u/Мой диск/mm-client')).toBe(true);
    expect(() => security.assertLocalDataDir('/Users/u/My Drive/mm')).toThrow(/Google Drive/);
    expect(() => security.assertLocalDataDir('relative/dir')).toThrow(/абсолютным/);
    expect(security.resolveDataDir({ env: { MM_CLIENT_TRACK: 'mostiq' }, home: '/Users/test' }))
      .toBe(path.join('/Users/test', 'work', 'mm-client-data', 'mostiq'));
  });
});

describe('preload.cjs: mmConfirmSend передаёт ТОЛЬКО { thread_id, text }', () => {
  it('отбрасывает поддельные метки канала/получателя/токены от рендерера', async () => {
    const { mostiq, invoke } = loadPreload();
    await mostiq.mmConfirmSend({
      thread_id: 'p1', text: 'Привет', channel_id: 'evil', root_id: 'evil', channel_name: 'Подмена',
      recipient_label: '@attacker', confirm_token: 'forged', consent: 'forged-hmac', MM_SEND_IPC_SECRET: 'steal',
    });
    expect(invoke).toHaveBeenCalledWith('mm:confirm-send', { thread_id: 'p1', text: 'Привет' });
    expect(Object.keys(invoke.mock.calls[0][1] as object)).toEqual(['thread_id', 'text']);
  });
});

describe('AD-001: mm:confirm-send — prepare -> доверенный диалог -> HMAC -> send', () => {
  it('happy path: сначала prepare у core, доверенные SQLite-поля в диалоге, HMAC только после «Отправить»', async () => {
    const ctx = seededDb();
    try {
      const secret = randomBytes(32).toString('hex');
      const mm = fakeMmFetch();
      const bridge = makeCoreBridge(ctx, { MM_SEND_IPC_SECRET: secret }, mm.impl);
      const dialog = vi.fn(async (_o: DialogOptions) => ({ response: 1 }));
      const handlers = makeIpc({ client: bridge, confirmSendDialog: dialog, sendIpcSecret: secret });
      expect(() => handlers.get(ipc.CHANNELS.mmConfirmSend)!({ trusted: false }, { thread_id: 'p1', text: 'x' })).toThrow(/Недоверенный/);
      const res = await handlers.get(ipc.CHANNELS.mmConfirmSend)!(EV, {
        thread_id: 'p1', text: 'Привет команде', channel_name: 'Подделка', recipient_label: '@attacker',
      }) as { ok: boolean; post: { id: string } };
      expect(res).toMatchObject({ ok: true, post: { id: 'p_sent' } });
      expect(bridge.calls.map((c) => c.path)).toEqual(['/mm/send/prepare', '/threads/p1/send']);
      expect(bridge.calls[0].body).toEqual({ thread_id: 'p1', text: 'Привет команде' });
      const opts = dialog.mock.calls[0][0];
      expect([opts.message, opts.detail].join('\n')).toContain('Разработка'); // доверенный channel_name из SQLite
      expect(opts.detail).toContain('Привет команде');
      expect(JSON.stringify(opts)).not.toMatch(/Подделка|@attacker/);
      expect(opts.buttons).toEqual(['Отмена', 'Отправить']);
      expect([opts.defaultId, opts.cancelId]).toEqual([0, 0]);
      const sendCall = bridge.calls[1];
      expect(sendCall.body).toMatchObject({ confirmed: true, text: 'Привет команде' });
      expect(sendCall.body.confirm_token).toBeTruthy();
      expect(mm.calls).toHaveLength(1);
      expect(mm.calls[0][0]).toBe('https://mm.sberdevices.ru/api/v4/posts');
      expect(JSON.stringify(mm.calls)).not.toContain(secret);
    } finally { ctx.close(); }
  });

  it('HMAC X-Mostiq-Send-Consent = HMAC-SHA256(secret, token:channel:root:sha256); подделка -> 403', async () => {
    const ctx = seededDb();
    try {
      const secret = randomBytes(32).toString('hex');
      const mm = fakeMmFetch();
      const bridge = makeCoreBridge(ctx, { MM_SEND_IPC_SECRET: secret }, mm.impl);
      const dialog = vi.fn(async (_o: DialogOptions) => ({ response: 1 }));
      const ok = makeIpc({ client: bridge, confirmSendDialog: dialog, sendIpcSecret: secret });
      await ok.get(ipc.CHANNELS.mmConfirmSend)!(EV, { thread_id: 'p1', text: 'ok' });
      const sendCall = bridge.calls.find((c) => c.path.endsWith('/send'))!;
      const preview = coreSend.prepareMmSend(ctx.db, { thread_id: 'p1', text: 'ok' });
      const message = `${sendCall.body.confirm_token}:c_dev:p1:${coreSend.textSha256('ok')}`;
      expect(sendCall.headers[security.SEND_CONSENT_HEADER]).toBe(createHmac('sha256', secret).update(message).digest('hex'));
      expect(preview).toMatchObject({ channel_id: 'c_dev', root_id: 'p1' });
      // Поддельная подпись другим секретом: core отказывает ДО сетевого вызова в MM.
      const forged = makeIpc({ client: bridge, confirmSendDialog: dialog, sendIpcSecret: 'attacker-secret' });
      await expect(forged.get(ipc.CHANNELS.mmConfirmSend)!(EV, { thread_id: 'p1', text: 'ok' }))
        .rejects.toThrow(/MM_SEND_CONSENT_REQUIRED/);
      expect(mm.calls).toHaveLength(1); // подделка не дошла до POST /api/v4/posts
    } finally { ctx.close(); }
  });

  it('отмена в диалоге прерывает отправку: нет /send и нет POST /api/v4/posts', async () => {
    const ctx = seededDb();
    try {
      const mm = fakeMmFetch();
      const bridge = makeCoreBridge(ctx, { MM_SEND_IPC_SECRET: 'sec' }, mm.impl);
      const dialog = vi.fn(async (_o: DialogOptions) => ({ response: 0 }));
      const handlers = makeIpc({ client: bridge, confirmSendDialog: dialog, sendIpcSecret: 'sec' });
      const res = await handlers.get(ipc.CHANNELS.mmConfirmSend)!(EV, { thread_id: 'p1', text: 'стоп' });
      expect(res).toEqual({ cancelled: true });
      expect(bridge.calls.map((c) => c.path)).toEqual(['/mm/send/prepare']);
      expect(mm.calls).toHaveLength(0);
    } finally { ctx.close(); }
  });

  it('без MM_SEND_IPC_SECRET Main отказывает MM_SEND_IPC_REQUIRED; core fail-closed 403/400 даже с заголовком', async () => {
    const ctx = seededDb();
    try {
      const mm = fakeMmFetch();
      const bridge = makeCoreBridge(ctx, {}, mm.impl);
      const dialog = vi.fn(async (_o: DialogOptions) => ({ response: 1 }));
      const noSecret = makeIpc({ client: bridge, confirmSendDialog: dialog, sendIpcSecret: '' });
      expect(await noSecret.get(ipc.CHANNELS.mmConfirmSend)!(EV, { thread_id: 'p1', text: 'hi' }))
        .toEqual({ ok: false, error_code: 'MM_SEND_IPC_REQUIRED' });
      expect(mm.calls).toHaveLength(0);
      const prep = coreSend.prepareMmSend(ctx.db, { thread_id: 'p1', text: 'hi' });
      const base = { confirm_token: prep.confirm_token, text: 'hi', confirmed: true };
      const forgedHeader = createHmac('sha256', 'guess').update(`${prep.confirm_token}:c_dev:p1:${coreSend.textSha256('hi')}`).digest('hex');
      await expect(coreSend.sendMmMessage(ctx.db, ctx.dir, base, { env: {}, consentHeader: forgedHeader, fetchImpl: mm.impl }))
        .rejects.toMatchObject({ status: 403, code: 'MM_SEND_IPC_REQUIRED' });
      await expect(coreSend.sendMmMessage(ctx.db, ctx.dir, { ...base, confirmed: false }, { env: { MM_SEND_IPC_SECRET: 's' }, fetchImpl: mm.impl }))
        .rejects.toMatchObject({ status: 400, code: 'MM_SEND_CONFIRMATION_REQUIRED' });
      expect(mm.calls).toHaveLength(0);
      expect(await makeIpc({ client: bridge, confirmSendDialog: dialog }).get(ipc.CHANNELS.mmConfirmSend)!(EV, { thread_id: 'p1', text: '  ' }))
        .toEqual({ ok: false, error_code: 'MM_SEND_INVALID_PAYLOAD' });
    } finally { ctx.close(); }
  });

  it('F-001 & F-015: длинный текст помечается в диалоге (sha256+длина), а секрет buildCoreEnv -> registerIpc работает end-to-end', async () => {
    const ctx = seededDb();
    try {
      const mm = fakeMmFetch();
      const coreEnv = security.buildCoreEnv({ dataDir: ctx.dir, port: 8787, baseEnv: {}, token: 't' });
      const bridge = makeCoreBridge(ctx, coreEnv, mm.impl);
      const dialog = vi.fn(async (_o: DialogOptions) => ({ response: 1 }));
      const handlers = makeIpc({ client: bridge, confirmSendDialog: dialog, sendIpcSecret: coreEnv.MM_SEND_IPC_SECRET });
      const res = await handlers.get(ipc.CHANNELS.mmConfirmSend)!(EV, { thread_id: 'p1', text: 'А'.repeat(1200) }) as { ok: boolean };
      expect(res.ok).toBe(true);
      expect(dialog.mock.calls[0][0].detail).toMatch(/Показаны первые 1000 из 1200 символов · sha256: [0-9a-f]{12}/);
    } finally { ctx.close(); }
  });

  it('createCoreClient ходит только на loopback с Bearer-токеном Core', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{"ok":true}', { status: 200 }));
    const client = ipc.createCoreClient({
      port: 8787, dataDir: '/tmp/mm-x', fetchImpl,
      fsImpl: { readFileSync: () => 'core-token' } as unknown as typeof import('node:fs'),
    });
    await client.request('/mm/send/prepare', { method: 'POST', body: { thread_id: 'p1', text: 'x' } });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as FetchCall;
    expect(url).toBe('http://127.0.0.1:8787/api/v1/mm/send/prepare');
    expect(init.headers?.Authorization).toBe('Bearer core-token');
    const evil = ipc.createCoreClient({ port: '8787@evil.example', dataDir: '/tmp/mm-x', fetchImpl });
    await expect(evil.request('/health')).rejects.toThrow(/loopback/);
  });
});

describe('core-process.mjs: супервизор передаёт секрет только в env дочернего Core', () => {
  it('loopback-окружение, рестарт после падения, остановка без рестарта', () => {
    const spawned: { args: string[]; options: { env: Record<string, string> }; emit: (ev: string, ...a: unknown[]) => boolean }[] = [];
    const scheduled: (() => void)[] = [];
    const env = security.buildCoreEnv({ dataDir: '/tmp/mm-sup', baseEnv: {} });
    const supervisor = createCoreSupervisor({
      entry: '/repo/packages/mostiq-core/src/index.js',
      env,
      spawnImpl: (_exec: string, args: string[], options: { env: Record<string, string> }) => {
        const child = Object.assign(new EventEmitter(), {
          pid: 1000 + spawned.length, stdout: new EventEmitter(), stderr: new EventEmitter(), args, options,
        }) as unknown as EventEmitter & Record<string, unknown>;
        child.kill = () => child.emit('exit', 0, 'SIGTERM');
        spawned.push(child as unknown as typeof spawned[number]);
        return child;
      },
      timer: (cb: () => void) => { scheduled.push(cb); return scheduled.length; },
      clearTimer: () => {},
      restartDelayMs: 1,
    });
    expect(supervisor.start().state).toBe('starting');
    expect(spawned[0].options.env).toMatchObject({ MM_CLIENT_DATA_DIR: '/tmp/mm-sup', MM_CORE_HOST: '127.0.0.1', ELECTRON_RUN_AS_NODE: '1', MM_SEND_IPC_SECRET: env.MM_SEND_IPC_SECRET });
    expect(supervisor.markReady().state).toBe('ready');
    spawned[0].emit('exit', 1, null);
    expect(supervisor.status()).toMatchObject({ state: 'error', restarts: 1 });
    scheduled[0]();
    expect(spawned).toHaveLength(2);
    expect(supervisor.stop().state).toBe('stopped');
  });
});
