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

test('UX-v13 REQ-02: preload -> registerIpc -> ipc-send пробрасывает reply_to_post_id и режет поддельные поля', async () => {
  const { createRequire } = await import('node:module');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { registerIpc } = await import('../ipc.mjs');
  const calls = [], handlers = new Map();
  const client = {
    async request(pathname, init = {}) {
      calls.push({ pathname, body: init.body });
      if (pathname === '/mm/send/prepare') return { confirm_token: 'tok-1', channel_id: 'c_dev', root_id: init.body.root_id || 'p1', reply_to_post_id: init.body.reply_to_post_id || '', channel_name: 'Разработка', recipient_label: '#dev', text_preview: init.body.text, text_sha256: 'abc123def456' };
      return { post_id: 'p_sent' };
    },
  };
  registerIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, shell: { openExternal: async () => {} },
    client, port: 8787, track: 'mostiq', dataDir: '/tmp/m', getStatus: () => ({}), getAppInfo: () => ({}),
    showNotificationToast: () => {}, isTrustedSender: (ev) => Boolean(ev?.trusted), openMmAuth: () => {}, clearMmAuth: () => {},
    confirmSendDialog: async () => ({ response: 1 }), sendIpcSecret: 'test-secret', env: {},
  });
  const exposed = new Map();
  const code = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../preload.cjs'), 'utf8');
  const localRequire = createRequire(import.meta.url);
  new Function('require', 'module', 'exports', code)((id) => (id === 'electron' ? {
    contextBridge: { exposeInMainWorld: (n, api) => exposed.set(n, api) },
    ipcRenderer: { invoke: (ch, payload) => handlers.get(ch)({ trusted: true }, payload), on: () => {}, removeListener: () => {} },
  } : localRequire(id)), { exports: {} }, {});

  const api = exposed.get('mostiq');
  assert.equal((await api.mmConfirmSend({ thread_id: 'th-1', reply_to_post_id: 'p-42', text: 'ответ', channel_id: 'evil', root_id: 'evil', channel_name: 'Подмена', recipient_label: '@evil' })).ok, true);
  assert.deepEqual(calls[0], { pathname: '/mm/send/prepare', body: { thread_id: 'th-1', reply_to_post_id: 'p-42', text: 'ответ' } });
  assert.equal(calls[1].pathname, '/threads/th-1/send');
  assert.equal(calls[1].body.reply_to_post_id, 'p-42');
  assert.equal((await api.mmConfirmSend({ channel_id: 'c_dev', root_id: 'p1', reply_to_post_id: 'p2', text: 'в канал', channel_name: 'Подмена' })).ok, true);
  assert.deepEqual(calls[2], { pathname: '/mm/send/prepare', body: { channel_id: 'c_dev', root_id: 'p1', reply_to_post_id: 'p2', text: 'в канал' } });
  assert.equal(calls[3].pathname, '/channels/c_dev/send');
  assert.equal(calls[3].body.reply_to_post_id, 'p2');
});

test('UX-v14: preload -> registerIpc -> handleSetCustomStatus, handleToggleFavorite, handleMoveChannelCategory, handleSetStatus', async () => {
  const { createRequire } = await import('node:module');
  const { createHmac, randomBytes } = await import('node:crypto');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { SEND_CONSENT_HEADER } = await import('../security.mjs');
  const { handleSetStatus } = await import('../security-sidebar.mjs');
  const { registerIpc } = await import('../ipc.mjs');

  const secret = randomBytes(32).toString('hex');
  const calls = [];
  const handlers = new Map();
  let allow = true;
  const client = {
    async request(pathname, init = {}) {
      calls.push({ pathname, method: init.method || 'GET', headers: init.headers || {}, body: init.body || {} });
      if (pathname.endsWith('/category') && init.body?.display_name) return { ok: true, category_id: 'cat-new' };
      return { ok: true };
    },
  };
  registerIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) }, shell: { openExternal: async () => {} },
    client, port: 8787, track: 'mostiq', dataDir: '/tmp/m', getStatus: () => ({}), getAppInfo: () => ({}),
    showNotificationToast: () => {}, isTrustedSender: (ev) => Boolean(ev?.trusted), openMmAuth: () => {}, clearMmAuth: () => {},
    confirmSendDialog: async () => ({ response: allow ? 1 : 0 }), sendIpcSecret: secret, env: {},
  });
  const exposed = new Map();
  const code = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../preload.cjs'), 'utf8');
  const localRequire = createRequire(import.meta.url);
  new Function('require', 'module', 'exports', code)((id) => (id === 'electron' ? {
    contextBridge: { exposeInMainWorld: (n, api) => exposed.set(n, api) },
    ipcRenderer: { invoke: (ch, payload) => handlers.get(ch)({ trusted: true }, payload), on: () => {}, removeListener: () => {} },
  } : localRequire(id)), { exports: {} }, {});

  const api = exposed.get('mostiq');
  const hmac = (status, b) => createHmac('sha256', secret).update(`${status}:${b.ts}:${b.nonce}`).digest('hex');

  const st = await handleSetStatus({ status: 'dnd', dnd_end_time: 1900000000, client, confirmSendDialog: async () => true, secret });
  assert.equal(st.ok, true);
  assert.equal(calls[0].pathname, '/api/presence/me');
  assert.equal(calls[0].body.dnd_end_time, 1900000000);
  assert.equal(calls[0].headers[SEND_CONSENT_HEADER], hmac('dnd', calls[0].body));

  const cs = await api.setCustomStatus({ text: 'На встрече', emoji: ':calendar:', confirm_token: 'forged' });
  assert.equal(cs.ok, true);
  assert.equal(calls[1].pathname, '/presence/me/custom');
  assert.equal(calls[1].method, 'PUT');
  assert.equal(calls[1].body.text, 'На встрече');
  assert.equal(calls[1].body.emoji, 'calendar');
  assert.equal(calls[1].headers[SEND_CONSENT_HEADER], hmac('custom', calls[1].body));

  const csDel = await api.setCustomStatus({ clear: true });
  assert.equal(csDel.ok, true);
  assert.equal(calls[2].method, 'DELETE');
  assert.equal(calls[2].headers[SEND_CONSENT_HEADER], hmac('custom_delete', calls[2].body));

  const fav = await api.toggleFavorite({ channelId: 'ch_1', teamId: 't_1', favorite: true });
  assert.equal(fav.ok, true);
  assert.equal(calls[3].pathname, '/channels/ch_1/favorite');
  assert.equal(calls[3].body.favorite, true);
  assert.equal(calls[3].headers[SEND_CONSENT_HEADER], hmac('sidebar:preferences', calls[3].body));

  const mv = await api.moveChannelCategory({ channelId: 'dm_1', teamId: 't_1', categoryId: 'favorites' });
  assert.equal(mv.ok, true);
  assert.equal(calls[4].pathname, '/channels/dm_1/category');
  assert.equal(calls[4].body.category_id, 'favorites');
  assert.equal(calls[4].body.action, 'move');
  assert.equal(calls[4].headers[SEND_CONSENT_HEADER], hmac('sidebar:move', calls[4].body));

  const cr = await api.moveChannelCategory({ channelId: 'dm_1', teamId: 't_1', displayName: 'Важные' });
  assert.equal(cr.ok, true);
  assert.equal(cr.category_id, 'cat-new');
  assert.equal(calls[5].body.display_name, 'Важные');
  assert.equal(calls[5].body.action, 'create');
  assert.equal(calls[5].headers[SEND_CONSENT_HEADER], hmac('sidebar:create', calls[5].body));

  allow = false;
  assert.deepEqual(await api.toggleFavorite({ channelId: 'ch_1', favorite: false }), { cancelled: true });
  assert.equal(calls.length, 6);
});

test('UX-v14: security-sidebar валидирует входные параметры в main-процессе', async () => {
  const {
    handleMoveChannelCategory, handleSetCustomStatus, handleSetStatus, handleToggleFavorite,
  } = await import('../security-sidebar.mjs');
  const noop = { client: { request: async () => ({ ok: true }) }, confirmSendDialog: async () => true, secret: 's' };

  assert.deepEqual(await handleSetStatus({ status: 'online', dnd_end_time: 1000, ...noop }), { ok: false, error_code: 'MM_STATUS_INVALID' });
  assert.deepEqual(await handleSetStatus({ status: 'dnd', dnd_end_time: -5, ...noop }), { ok: false, error_code: 'MM_STATUS_INVALID' });
  assert.deepEqual(await handleSetStatus({ status: 'dnd', dnd_end_time: 1.5, ...noop }), { ok: false, error_code: 'MM_STATUS_INVALID' });

  assert.deepEqual(await handleSetCustomStatus({ text: 'a'.repeat(101), ...noop }), { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' });
  assert.deepEqual(await handleSetCustomStatus({ text: 'bad\u0007', ...noop }), { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' });
  assert.deepEqual(await handleSetCustomStatus({ emoji: 'bad emoji!', ...noop }), { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' });
  assert.deepEqual(await handleSetCustomStatus({ text: 'ok', duration: 'bad duration', ...noop }), { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' });
  assert.deepEqual(await handleSetCustomStatus({ text: 'ok', expires_at: 0, ...noop }), { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' });
  assert.deepEqual(await handleSetCustomStatus({ text: 'ok', expires_at: 'bad\n', ...noop }), { ok: false, error_code: 'MM_CUSTOM_STATUS_INVALID' });

  assert.deepEqual(await handleToggleFavorite({ channelId: 'ch_1', teamId: 'bad team', favorite: true, ...noop }), { ok: false, error_code: 'MM_SIDEBAR_INVALID' });
  assert.deepEqual(await handleMoveChannelCategory({ channelId: 'ch_1', teamId: '../x', categoryId: 'favorites', ...noop }), { ok: false, error_code: 'MM_SIDEBAR_INVALID' });
  assert.deepEqual(await handleMoveChannelCategory({ channelId: 'ch_1', displayName: 'x'.repeat(65), ...noop }), { ok: false, error_code: 'MM_SIDEBAR_INVALID' });
  assert.deepEqual(await handleMoveChannelCategory({ channelId: 'ch_1', displayName: 'bad\u0000', ...noop }), { ok: false, error_code: 'MM_SIDEBAR_INVALID' });
});
