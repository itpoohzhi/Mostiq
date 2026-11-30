import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import {
  WEB_PREFERENCES,
  assertLocalDataDir,
  buildCoreEnv,
  coreBaseUrl,
  createBeforeRequestHandler,
  isAllowedNavigation,
  isCloudPath,
  isCorporateWrite,
  isLoopbackUrl,
  readApiToken,
  resolveDataDir,
  sanitizeApiRequest,
} from '../../electron/security.mjs';
import { createCoreSupervisor } from '../../electron/core-process.mjs';
import { normalizeMmLoginUrl } from '../../electron/mm-auth.mjs';

describe('security.mjs: жёсткие инварианты', () => {
  it('webPreferences изолированы', () => {
    expect(WEB_PREFERENCES.contextIsolation).toBe(true);
    expect(WEB_PREFERENCES.sandbox).toBe(true);
    expect(WEB_PREFERENCES.nodeIntegration).toBe(false);
  });

  it('разрешает только loopback и запрещает write в корпоративный MM', () => {
    expect(coreBaseUrl(8787)).toBe('http://127.0.0.1:8787');
    expect(isLoopbackUrl('http://127.0.0.1:8787/api/v1/health')).toBe(true);
    expect(isLoopbackUrl('http://localhost:1234/v1')).toBe(true);
    expect(isLoopbackUrl('http://localhost:1234/v1', { allowedPorts: [8787] })).toBe(false);
    expect(isLoopbackUrl('https://mm.sberdevices.ru/api/v4/users')).toBe(false);
    const handler = createBeforeRequestHandler({ allowedPorts: [8787] });
    handler({ url: 'http://127.0.0.1:8787/api/v1/health' }, (res: { cancel: boolean }) => expect(res.cancel).toBe(false));
    handler({ url: 'http://127.0.0.1:9999/debug' }, (res: { cancel: boolean }) => expect(res.cancel).toBe(true));
    expect(normalizeMmLoginUrl('https://mm.sberdevices.ru/sberdevices/channels/town-square').origin).toBe('https://mm.sberdevices.ru');
    expect(() => normalizeMmLoginUrl('http://mm.sberdevices.ru')).toThrow();
    expect(isCorporateWrite('https://mm.sberdevices.ru/api/v4/posts', 'POST')).toBe(true);
    expect(isCorporateWrite('https://mm.sberdevices.ru/api/v4/posts', 'GET')).toBe(false);
  });

  it('не пускает данные в Google Drive и требует абсолютный путь', () => {
    expect(isCloudPath('/Users/u/Мой диск/mm-client')).toBe(true);
    expect(isCloudPath('/Users/u/Library/CloudStorage/GoogleDrive-u@gmail.com/My Drive/db')).toBe(true);
    expect(() => assertLocalDataDir('/Users/u/My Drive/mm')).toThrow(/Google Drive/);
    expect(() => assertLocalDataDir('relative/dir')).toThrow(/абсолютным/);
    expect(assertLocalDataDir('/Users/u/work/mm-client-data/mostiq')).toBe('/Users/u/work/mm-client-data/mostiq');
  });

  it('строит каталог данных и окружение Core только на loopback', () => {
    const dir = resolveDataDir({ env: { MM_CLIENT_TRACK: 'mostiq' }, home: '/Users/test' });
    expect(dir).toBe(path.join('/Users/test', 'work', 'mm-client-data', 'mostiq'));
    expect(resolveDataDir({ env: { MM_CLIENT_DATA_DIR: '/tmp/mm-x' }, home: '/Users/test' })).toBe('/tmp/mm-x');

    const env = buildCoreEnv({ dataDir: '/tmp/mm-x', port: 9000, baseEnv: {}, token: 'secret' });
    expect(env.MM_CLIENT_DATA_DIR).toBe('/tmp/mm-x');
    expect(env.MM_CORE_HOST).toBe('127.0.0.1');
    expect(env.MM_CORE_PORT).toBe('9000');
    expect(env.MM_MM_READONLY).toBe('1');
    expect(env.MM_CORE_API_TOKEN).toBe('secret');
    expect(env.MM_LLM_BASE_URL).toBeUndefined();
  });

  it('читает токен из api-token или api.token', () => {
    const files: Record<string, string> = { '/tmp/mm/api.token': 'tok-2\n' };
    const fsImpl = {
      readFileSync(file: string) {
        if (files[file] === undefined) throw new Error('ENOENT');
        return files[file];
      },
    };
    expect(readApiToken('/tmp/mm', fsImpl as never)).toBe('tok-2');
    files['/tmp/mm/api-token'] = 'tok-1';
    expect(readApiToken('/tmp/mm', fsImpl as never)).toBe('tok-1');
    expect(readApiToken('/tmp/none', fsImpl as never)).toBe('');
  });

  it('санитизирует IPC-запросы и режет внешние URL/методы', () => {
    expect(sanitizeApiRequest({ path: '/inbox?tab=muted' })).toEqual({ path: '/inbox?tab=muted', method: 'GET', body: null });
    expect(sanitizeApiRequest({ path: '/mute-rules', method: 'post', body: { scope: 'thread' } }).method).toBe('POST');
    expect(() => sanitizeApiRequest({ path: 'https://mm.sberdevices.ru/api/v4/posts' })).toThrow();
    expect(() => sanitizeApiRequest({ path: '/\t/attacker.example/steal' })).toThrow();
    expect(() => sanitizeApiRequest({ path: '/../../etc/passwd' })).toThrow();
    expect(() => sanitizeApiRequest({ path: '/health', method: 'TRACE' })).toThrow();
    expect(() => sanitizeApiRequest({ path: '/health', body: 'raw' })).toThrow();
  });

  it('навигация разрешена только dev-loopback и локальному dist', () => {
    const options = { devServerUrl: 'http://127.0.0.1:5273', appRoot: '/app/desktop' };
    expect(isAllowedNavigation('http://127.0.0.1:5273/index.html', options)).toBe(true);
    expect(isAllowedNavigation('http://127.0.0.1:52730/index.html', options)).toBe(false);
    expect(isAllowedNavigation('file:///app/desktop/dist/index.html', options)).toBe(true);
    expect(isAllowedNavigation('https://mm.sberdevices.ru/', options)).toBe(false);
    expect(isAllowedNavigation('file:///etc/passwd', options)).toBe(false);
  });
});

describe('core-process.mjs: супервизор', () => {
  function setup() {
    const spawned: EventEmitter[] = [];
    const scheduled: (() => void)[] = [];
    const spawnImpl = (_exec: string, args: string[], options: { env: Record<string, string> }) => {
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      child.pid = 1000 + spawned.length;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.args = args;
      child.options = options;
      child.kill = () => child.emit('exit', 0, 'SIGTERM');
      spawned.push(child);
      return child;
    };
    const supervisor = createCoreSupervisor({
      entry: '/repo/packages/mostiq-core/src/index.js',
      env: buildCoreEnv({ dataDir: '/tmp/mm-sup', baseEnv: {} }),
      spawnImpl,
      timer: (cb: () => void) => { scheduled.push(cb); return scheduled.length; },
      clearTimer: () => {},
      restartDelayMs: 1,
    });
    return { supervisor, spawned, scheduled };
  }

  it('запускает Core c loopback-окружением и рестартует после падения', () => {
    const { supervisor, spawned, scheduled } = setup();
    expect(supervisor.start().state).toBe('starting');
    const first = spawned[0] as unknown as { args: string[]; options: { env: Record<string, string> } };
    expect(first.args[0]).toBe('/repo/packages/mostiq-core/src/index.js');
    expect(first.options.env.MM_CLIENT_DATA_DIR).toBe('/tmp/mm-sup');
    expect(first.options.env.MM_CORE_HOST).toBe('127.0.0.1');
    expect(first.options.env.ELECTRON_RUN_AS_NODE).toBe('1');

    expect(supervisor.markReady().state).toBe('ready');
    spawned[0].emit('exit', 1, null);
    expect(supervisor.status().state).toBe('error');
    expect(supervisor.status().restarts).toBe(1);
    expect(scheduled).toHaveLength(1);
    scheduled[0]();
    expect(spawned).toHaveLength(2);
  });

  it('останавливается без рестарта', () => {
    const { supervisor, spawned, scheduled } = setup();
    supervisor.start();
    expect(supervisor.stop().state).toBe('stopped');
    expect(spawned).toHaveLength(1);
    expect(scheduled).toHaveLength(0);
  });
});
