import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ALLOWED_METHODS, ALLOWED_PUT_PATHS, sanitizeApiRequest } from '../security.mjs';

test('REQ-04/AD-006: ALLOWED_METHODS includes PUT and restricts PUT to allowlisted Core paths', () => {
  assert.ok(ALLOWED_METHODS.includes('PUT'));
  assert.ok(ALLOWED_PUT_PATHS.length === 3);

  for (const path of ['/settings/indexer', '/settings/agent-home', '/agent-home/AGENTS.md']) {
    const res = sanitizeApiRequest({ method: 'PUT', path: `/api/v1${path}`, body: { ok: true } });
    assert.equal(res.method, 'PUT');
    assert.equal(res.path, `/api/v1${path}`);
  }

  assert.throws(
    () => sanitizeApiRequest({ method: 'PUT', path: '/api/v1/threads/th-1/triage', body: {} }),
    /Метод PUT запрещён/,
  );
  assert.throws(
    () => sanitizeApiRequest({ method: 'POST', path: '/api/v1/posts/p1/reactions', body: {} }),
    /mm:reaction/,
  );
  assert.throws(
    () => sanitizeApiRequest({ method: 'DELETE', path: '/api/v1/posts/p1/reactions/%2B1', body: null }),
    /mm:reaction/,
  );
  assert.throws(
    () => sanitizeApiRequest({ method: 'POST', path: '/api/v1/channels/c_dev/send', body: { text: 'x' } }),
    /mm:confirm-send/,
  );
  assert.throws(
    () => sanitizeApiRequest({ method: 'POST', path: '/api/v1/threads/th1/send', body: { text: 'x' } }),
    /mm:confirm-send/,
  );
  assert.throws(
    () => sanitizeApiRequest({ method: 'POST', path: '/api/v1/mm/reactions/prepare', body: {} }),
    /mm:reaction/,
  );
  assert.throws(
    () => sanitizeApiRequest({ method: 'POST', path: '/api/v1/mm/reactions/execute', body: {} }),
    /mm:reaction/,
  );
});

test('F-012 e2e: preload -> registerIpc (mm:confirm-send) -> prepareMmSend сохраняет root_id для channel_id', async () => {
  const { createRequire } = await import('node:module');
  const { randomBytes } = await import('node:crypto');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { ALLOWED_METHODS, ALLOWED_PUT_PATHS, SEND_CONSENT_HEADER, sanitizeApiRequest } = await import('../security.mjs');
  const { registerIpc } = await import('../ipc.mjs');
  const { prepareMmSend, sendMmMessage } = await import('../../../../packages/mostiq-core/src/mm-send.js');
  const { seededDb } = await import('../../../../packages/mostiq-core/test/helpers.js');

  const ctx = seededDb();
  try {
    const secret = randomBytes(32).toString('hex');
    const postedBodies = [];
    const handlers = new Map();
    const client = {
      async request(pathname, init = {}) {
        if (pathname === '/mm/send/prepare') return prepareMmSend(ctx.db, init.body);
        if (pathname === '/channels/c_dev/send') {
          return sendMmMessage(ctx.db, ctx.dir, { ...init.body, channel_id: 'c_dev' }, {
            env: { MM_SEND_IPC_SECRET: secret },
            consentHeader: init.headers?.[SEND_CONSENT_HEADER] || init.headers?.['x-mostiq-send-consent'] || '',
            fetchImpl: async (_u, reqInit) => {
              const parsed = JSON.parse(String(reqInit.body || '{}'));
              postedBodies.push(parsed);
              return { ok: true, status: 201, async json() { return { id: 'p_new', create_at: Date.now(), ...parsed }; } };
            },
          });
        }
        throw new Error(`unexpected path: ${pathname}`);
      },
    };
    registerIpc({
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      shell: { openExternal: async () => {} },
      client,
      port: 8787,
      track: 'mostiq',
      dataDir: ctx.dir,
      getStatus: () => ({}),
      getAppInfo: () => ({}),
      showNotificationToast: () => {},
      isTrustedSender: (ev) => Boolean(ev?.trusted),
      openMmAuth: () => {},
      clearMmAuth: () => {},
      confirmSendDialog: async () => ({ response: 1 }),
      sendIpcSecret: secret,
      env: {},
    });

    const exposed = new Map();
    const preloadPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../preload.cjs');
    const code = fs.readFileSync(preloadPath, 'utf8');
    const localRequire = createRequire(import.meta.url);
    const fn = new Function('require', 'module', 'exports', code);
    const stubRequire = (id) => (id === 'electron' ? {
      contextBridge: { exposeInMainWorld: (n, api) => exposed.set(n, api) },
      ipcRenderer: {
        invoke: (ch, payload) => handlers.get(ch)({ trusted: true }, payload),
        on: () => {},
        removeListener: () => {},
      },
    } : localRequire(id));
    fn(stubRequire, { exports: {} }, {});

    const res = await exposed.get('mostiq').mmConfirmSend({ channel_id: 'c_dev', root_id: 'p1', text: 'ответ в тред канала' });
    assert.equal(res.ok, true);
    assert.equal(postedBodies.length, 1);
    assert.equal(postedBodies[0].channel_id, 'c_dev');
    assert.equal(postedBodies[0].root_id, 'p1');
  } finally {
    ctx.close();
  }
});
