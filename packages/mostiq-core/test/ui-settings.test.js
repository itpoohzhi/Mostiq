import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getSetting, setSetting } from '../src/db.js';
import { writeLlmToken, tokenFile, updateLlmConfig, testLlmConfig, GIGAGATEWAY_BASE_URL } from '../src/llm-settings.js';
import { startServer } from '../src/server.js';
import { testDb, api, openSse } from './helpers.js';

async function boot(t) {
  const ctx = testDb();
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, port: 0, env: {} });
  t.after(async () => {
    await srv.close();
    ctx.close();
  });
  return { ctx, srv };
}

function parseSseData(text, eventName) {
  const blocks = text.split('\n\n');
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const lines = blocks[i].split('\n');
    if (!lines.includes(`event: ${eventName}`)) continue;
    const dataLine = lines.find((line) => line.startsWith('data: '));
    if (dataLine) return JSON.parse(dataLine.slice(6));
  }
  return null;
}

test('GET /api/v1/settings/ui возвращает тему mattermost при пустом app_settings', async (t) => {
  const { ctx, srv } = await boot(t);
  assert.equal(getSetting(ctx.db, 'ui_settings', null), null);
  const res = await api(srv.url, srv.token, '/api/v1/settings/ui');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { settings: { theme: 'mattermost' } });
});

test('PATCH и GET /api/v1/settings/ui выполняют round-trip для sber и mattermost', async (t) => {
  const { srv } = await boot(t);

  const toSber = await api(srv.url, srv.token, '/api/v1/settings/ui', {
    method: 'PATCH',
    body: { theme: 'sber' },
  });
  assert.equal(toSber.status, 200);
  assert.deepEqual(toSber.body, { settings: { theme: 'sber' } });

  const afterSber = await api(srv.url, srv.token, '/api/v1/settings/ui');
  assert.equal(afterSber.status, 200);
  assert.deepEqual(afterSber.body, { settings: { theme: 'sber' } });

  const toMm = await api(srv.url, srv.token, '/api/v1/settings/ui', {
    method: 'PATCH',
    body: { theme: 'mattermost' },
  });
  assert.equal(toMm.status, 200);
  assert.deepEqual(toMm.body, { settings: { theme: 'mattermost' } });
});

test('PATCH /api/v1/settings/ui отклоняет невалидную тему и массив с кодом INVALID_THEME', async (t) => {
  const { srv } = await boot(t);

  const badTheme = await api(srv.url, srv.token, '/api/v1/settings/ui', {
    method: 'PATCH',
    body: { theme: 'neon-dark' },
  });
  assert.equal(badTheme.status, 400);
  assert.equal(badTheme.body?.error?.code, 'INVALID_THEME');

  const badArray = await api(srv.url, srv.token, '/api/v1/settings/ui', {
    method: 'PATCH',
    body: ['sber'],
  });
  assert.equal(badArray.status, 400);
  assert.equal(badArray.body?.error?.code, 'INVALID_THEME');
});

test('PATCH /api/v1/settings/ui отклоняет поля, похожие на секрет, не меняя тему в БД', async (t) => {
  const { ctx, srv } = await boot(t);
  setSetting(ctx.db, 'ui_settings', { theme: 'mattermost' });

  const res = await api(srv.url, srv.token, '/api/v1/settings/ui', {
    method: 'PATCH',
    body: { theme: 'sber', api_key: '123' },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body?.error?.code, 'SETTING_SECRET_FORBIDDEN');

  assert.deepEqual(getSetting(ctx.db, 'ui_settings', null), { theme: 'mattermost' });
  const current = await api(srv.url, srv.token, '/api/v1/settings/ui');
  assert.equal(current.status, 200);
  assert.deepEqual(current.body, { settings: { theme: 'mattermost' } });
});

test('GET /api/v1/settings/ui нормализует повреждённое значение темы в БД', async (t) => {
  const { ctx, srv } = await boot(t);
  setSetting(ctx.db, 'ui_settings', { theme: 'broken' });

  const res = await api(srv.url, srv.token, '/api/v1/settings/ui');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { settings: { theme: 'mattermost' } });
});

test('PATCH /api/v1/settings/ui публикует SSE-событие settings.updated со scope ui', async (t) => {
  const { srv } = await boot(t);
  const stream = openSse(srv.url, srv.token);
  t.after(() => stream.close());

  assert.equal(await stream.waitFor('event: hello'), true);

  const patched = await api(srv.url, srv.token, '/api/v1/settings/ui', {
    method: 'PATCH',
    body: { theme: 'sber' },
  });
  assert.equal(patched.status, 200);

  assert.equal(await stream.waitFor('event: settings.updated'), true);
  const payload = parseSseData(stream.text, 'settings.updated');
  assert.deepEqual(payload, { scope: 'ui', settings: { theme: 'sber' } });
});

test('writeLlmToken принудительно выставляет 0600 даже на существующий файл и отбрасывает пробельный токен', async (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const deps = { db: ctx.db, dataDir: ctx.dir, secretStore: {} };
  const file = tokenFile(deps);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o755 });
  fs.writeFileSync(file, 'old\n', { mode: 0o644 });
  fs.chmodSync(file, 0o644);

  await writeLlmToken(deps, '  sk-fresh-123  ');
  assert.equal(fs.readFileSync(file, 'utf8'), 'sk-fresh-123\n');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);

  const dto = await updateLlmConfig(deps, { token: '   ' });
  assert.equal(dto.has_token, false);
  assert.equal(fs.existsSync(file), false);
});

test('testLlmConfig тестирует переданный GigaGateway URL/токен и возвращает список моделей', async (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const seen = [];
  const res = await testLlmConfig(
    {
      db: ctx.db,
      dataDir: ctx.dir,
      secretStore: {},
      fetchImpl: async (url, init) => {
        seen.push({ url, auth: init?.headers?.authorization });
        return {
          ok: true,
          status: 200,
          async json() {
            return { data: [{ id: 'web-access/deepseek/deepseek-v4.1-flash' }, { id: 'web-access/Qwen/Qwen3.6-35B-A3B' }] };
          },
        };
      },
    },
    { base_url: GIGAGATEWAY_BASE_URL, model: 'web-access/deepseek/deepseek-v4.1-flash', token: 'sk-gg-test' },
  );
  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.equal(seen[0].url, `${GIGAGATEWAY_BASE_URL}/models`);
  assert.equal(seen[0].auth, 'Bearer sk-gg-test');
  assert.deepEqual(res.available_models, ['web-access/deepseek/deepseek-v4.1-flash', 'web-access/Qwen/Qwen3.6-35B-A3B']);
});

test('testLlmConfig не отправляет сохранённый/env токен на изменённый base_url и отклоняет небезопасный URL', async (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  const deps = {
    db: ctx.db,
    dataDir: ctx.dir,
    secretStore: {},
    env: { GIGAGATEWAY_API_KEY: 'sk-env-secret-must-not-leak', MM_LLM_API_KEY: 'sk-mm-secret' },
  };
  await updateLlmConfig(deps, {
    base_url: GIGAGATEWAY_BASE_URL,
    model: 'web-access/deepseek/deepseek-v4.1-flash',
    token: 'sk-saved-secret-must-not-leak',
  });

  const captured = [];
  const fetchImpl = async (url, init) => {
    captured.push({ url, auth: init?.headers?.authorization || null });
    return { ok: true, status: 200, async json() { return { data: [] }; } };
  };

  // Канонически эквивалентный сохранённому URL (регистр + хвостовой /) — сохранённый токен разрешён.
  // (env без ключей: по приоритету источников env выше локального файла, здесь проверяем именно сохранённый токен.)
  const sameUrl = await testLlmConfig({ ...deps, env: {}, fetchImpl }, {
    base_url: 'HTTPS://GIGAGATEWAY.EYE.SALUTE.RU/litellm/v1///',
  });
  assert.equal(sameUrl.ok, true);
  assert.equal(sameUrl.has_token, true);
  assert.equal(captured[0].auth, 'Bearer sk-saved-secret-must-not-leak');

  // Другой внешний HTTPS URL без явного draft token — ни saved, ни env токен не утекают.
  const otherHost = await testLlmConfig({ ...deps, fetchImpl }, {
    base_url: 'https://attacker.example.com/v1',
  });
  assert.equal(otherHost.ok, true);
  assert.equal(otherHost.has_token, false);
  assert.equal(captured[1].auth, null);

  // Попытка обойти сравнение через другой путь или порт — токен не подставляется.
  const otherPath = await testLlmConfig({ ...deps, fetchImpl }, {
    base_url: 'https://gigagateway.eye.salute.ru/other-path',
  });
  assert.equal(otherPath.has_token, false);
  assert.equal(captured[2].auth, null);

  // Невалидный URL (http:// вне loopback, credentials в URL) — отклоняется.
  await assert.rejects(
    () => testLlmConfig({ ...deps, fetchImpl }, { base_url: 'http://evil.example.com/v1' }),
    (err) => err?.code === 'LLM_HTTP_EXTERNAL',
  );
  await assert.rejects(
    () => testLlmConfig({ ...deps, fetchImpl }, { base_url: 'https://user:pass@gigagateway.eye.salute.ru/litellm/v1' }),
    (err) => err?.code === 'LLM_UNSAFE_URL',
  );
});
