import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAppMenu } from '../menu.mjs';
import {
  readCustomMenus,
  resolveCustomMenusPath,
  validateCustomMenuUrl,
  validateCustomMenusConfig,
  writeCustomMenus,
} from '../custom-menus-store.mjs';
import { registerCustomMenusIpc } from '../custom-menus-ipc.mjs';

test('REQ-02A: меню приложения 100% на русском без англоязычных ролей и с пользовательскими меню', () => {
  let checks = 0;
  let customMenuOpens = 0;
  const opened = [];
  const menu = buildAppMenu({
    onCheckUpdate: () => { checks += 1; },
    onOpenCustomMenus: () => { customMenuOpens += 1; },
    onOpenExternal: (url) => opened.push(url),
    customMenus: [
      {
        id: 'analytics',
        label: 'Аналитика',
        items: [
          { id: 'dash', label: 'Дашборд', url: 'https://metrics.example.ru/dash' },
          { id: 'bad', label: 'Плохая', url: 'javascript:alert(1)' },
        ],
      },
      { id: 'empty', label: 'Пустое', items: [] },
    ],
  });

  assert.deepEqual(menu.map((m) => m.label), ['Giga MostIQ', 'Правка', 'Окно', 'Аналитика', 'Пустое']);
  const serialized = JSON.stringify(menu);
  for (const forbidden of ['editMenu', 'windowMenu', 'services', 'appMenu', 'Hide', 'Show All', 'Quit']) {
    assert.equal(serialized.includes(forbidden), false, `запрещён маркер ${forbidden}`);
  }
  assert.deepEqual(menu[0].submenu.map((i) => i.role || i.type || i.label), [
    'about', 'Проверить обновления…', 'Настроить меню ссылок…', 'separator', 'hide', 'hideOthers', 'unhide', 'separator', 'quit',
  ]);
  assert.deepEqual(menu[1].submenu.map((i) => i.role || i.type), [
    'undo', 'redo', 'separator', 'cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll',
  ]);
  assert.deepEqual(menu[2].submenu.map((i) => i.role || i.type), [
    'minimize', 'zoom', 'separator', 'close', 'front',
  ]);
  menu[0].submenu.find((i) => i.label === 'Проверить обновления…').click();
  assert.equal(checks, 1);
  menu[0].submenu.find((i) => i.label === 'Настроить меню ссылок…').click();
  assert.equal(customMenuOpens, 1);
  const legacy = buildAppMenu(() => { checks += 1; });
  legacy[0].submenu[1].click();
  assert.equal(checks, 2);
  assert.doesNotThrow(() => legacy[0].submenu[2].click());

  menu[3].submenu[0].click();
  menu[3].submenu[1].click();
  assert.deepEqual(opened, ['https://metrics.example.ru/dash']);
  assert.equal(menu[4].submenu[0].label, 'Нет ссылок');
  assert.equal(menu[4].submenu[0].enabled, false);
});

test('REQ-02B: validateCustomMenuUrl и validateCustomMenusConfig отклоняют опасные URL и управляющие символы', () => {
  assert.equal(validateCustomMenuUrl('https://example.ru/path?a=1'), 'https://example.ru/path?a=1');
  assert.equal(validateCustomMenuUrl('http://127.0.0.1:8080/health'), 'http://127.0.0.1:8080/health');
  for (const bad of [
    '', '   ', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi', 'ftp://example.ru/a',
    'https://user:pass@example.ru/', 'https://example.ru/\n', 'https://example.ru/\u0000x', 'https://example.ru/\u007fx',
    `https://example.ru/${'a'.repeat(2040)}`,
  ]) {
    assert.equal(validateCustomMenuUrl(bad), null, `должен отклоняться: ${JSON.stringify(bad)}`);
  }

  assert.equal(validateCustomMenusConfig({ version: 2, menus: [] }).ok, false);
  assert.equal(validateCustomMenusConfig({
    version: 1,
    menus: Array.from({ length: 11 }, (_, i) => ({ id: `m${i}`, label: `Меню ${i}`, items: [] })),
  }).ok, false);
  assert.equal(validateCustomMenusConfig({
    version: 1,
    menus: [{ id: 'bad id!', label: 'Ок', items: [] }],
  }).ok, false);
  assert.equal(validateCustomMenusConfig({
    version: 1,
    menus: [{ id: 'm1', label: 'Ок\n', items: [] }],
  }).ok, false);
  assert.equal(validateCustomMenusConfig({
    version: 1,
    menus: [{ id: 'm1', label: 'А'.repeat(41), items: [] }],
  }).ok, false);
  assert.equal(validateCustomMenusConfig({
    version: 1,
    menus: [{
      id: 'm1',
      label: 'Меню',
      items: Array.from({ length: 26 }, (_, i) => ({ id: `i${i}`, label: `S${i}`, url: 'https://example.ru' })),
    }],
  }).ok, false);
});

test('REQ-02B: store поддерживает ENOENT без создания, атомарную запись 0o600, mutex, защиту от порчи и симлинков', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-cmenus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const empty = await readCustomMenus(dir);
  assert.deepEqual(empty, { ok: true, config: { version: 1, menus: [] }, exists: false });
  assert.equal(fs.existsSync(resolveCustomMenusPath(dir)), false);

  const cfg1 = { version: 1, menus: [{ id: 'm1', label: 'Документация', items: [{ id: 'i1', label: 'Вики', url: 'https://wiki.example.ru' }] }] };
  const cfg2 = { version: 1, menus: [{ id: 'm2', label: 'Мониторинг', items: [{ id: 'i2', label: 'Графана', url: 'https://grafana.example.ru' }] }] };
  const [r1, r2] = await Promise.all([writeCustomMenus(dir, cfg1), writeCustomMenus(dir, cfg2)]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);

  const filePath = resolveCustomMenusPath(dir);
  assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  assert.equal(fs.readdirSync(dir).some((name) => name.includes('.tmp.')), false);
  const loaded = await readCustomMenus(dir);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.config.menus[0].id, 'm2');

  const broken = '{ broken json !!!';
  fs.writeFileSync(filePath, broken, { mode: 0o600 });
  const corruptRes = await readCustomMenus(dir);
  assert.equal(corruptRes.ok, false);
  assert.equal(corruptRes.errorCode, 'CUSTOM_MENUS_CORRUPT');
  assert.equal(fs.readFileSync(filePath, 'utf8'), broken);

  const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-cmenus-sym-'));
  t.after(() => fs.rmSync(linkDir, { recursive: true, force: true }));
  const targetFile = path.join(linkDir, 'real.json');
  fs.writeFileSync(targetFile, JSON.stringify(cfg1));
  fs.symlinkSync(targetFile, resolveCustomMenusPath(linkDir));
  const symRead = await readCustomMenus(linkDir);
  assert.equal(symRead.ok, false);
  assert.equal(symRead.errorCode, 'CUSTOM_MENUS_SYMLINK');
  const symWrite = await writeCustomMenus(linkDir, cfg1);
  assert.equal(symWrite.ok, false);
  assert.equal(symWrite.errorCode, 'CUSTOM_MENUS_SYMLINK');
});

test('REQ-02B: custom-menus-ipc проверяет mainFrame и перестраивает меню при сохранении', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-cmenus-ipc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const handlers = new Map();
  const rebuilt = [];
  registerCustomMenusIpc({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    dataDir: dir,
    isTrustedSender: (ev) => ev?.trusted === true,
    onMenusUpdated: (cfg) => rebuilt.push(cfg),
  });
  const frame = {};
  const trustedEvent = { trusted: true, senderFrame: frame, sender: { mainFrame: frame } };

  const badSender = await handlers.get('customMenus:get')({ trusted: false, senderFrame: frame, sender: { mainFrame: frame } });
  assert.equal(badSender.errorCode, 'IPC_UNTRUSTED');
  const subframe = await handlers.get('customMenus:save')({ trusted: true, senderFrame: {}, sender: { mainFrame: frame } }, { version: 1, menus: [] });
  assert.equal(subframe.errorCode, 'IPC_UNTRUSTED');

  const invalid = await handlers.get('customMenus:save')(trustedEvent, {
    version: 1,
    menus: [{ id: 'm1', label: 'Меню', items: [{ id: 'i1', label: 'XSS', url: 'javascript:alert(1)' }] }],
  });
  assert.equal(invalid.ok, false);
  assert.equal(rebuilt.length, 0);

  const saved = await handlers.get('customMenus:save')(trustedEvent, {
    version: 1,
    menus: [{ id: 'm1', label: 'Ссылки', items: [{ id: 'i1', label: 'Портал', url: 'https://portal.example.ru' }] }],
  });
  assert.equal(saved.ok, true);
  assert.equal(rebuilt.length, 1);
  assert.equal(rebuilt[0].menus[0].label, 'Ссылки');
});

for (const [label, original] of [
  ['повреждённый JSON', '{ broken json !!!'],
  ['неподдерживаемая версия', '{"version": 99, "menus": []}'],
]) {
  test(`F-001: writeCustomMenus сохраняет исходные байты: ${label}`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-cmenus-corrupt-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const filePath = resolveCustomMenusPath(dir);
    const bytes = Buffer.from(original);
    fs.writeFileSync(filePath, bytes);

    const result = await writeCustomMenus(dir, { version: 1, menus: [] });

    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'CUSTOM_MENUS_CORRUPT');
    assert.deepEqual(fs.readFileSync(filePath), bytes);
    assert.deepEqual(fs.readdirSync(dir), ['custom-menus.json']);
  });

  test(`F-001: customMenus:save не перезаписывает файл и не перестраивает меню: ${label}`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-cmenus-ipc-corrupt-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const filePath = resolveCustomMenusPath(dir);
    const bytes = Buffer.from(original);
    fs.writeFileSync(filePath, bytes);
    const handlers = new Map();
    let rebuildCalls = 0;
    registerCustomMenusIpc({
      ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
      dataDir: dir,
      isTrustedSender: () => true,
      onMenusUpdated: () => { rebuildCalls += 1; },
    });
    const frame = {};
    const event = { senderFrame: frame, sender: { mainFrame: frame } };

    const result = await handlers.get('customMenus:save')(event, { version: 1, menus: [] });

    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'CUSTOM_MENUS_CORRUPT');
    assert.deepEqual(fs.readFileSync(filePath), bytes);
    assert.equal(rebuildCalls, 0);
    assert.deepEqual(fs.readdirSync(dir), ['custom-menus.json']);
  });
}

test('F-001: writeCustomMenus не игнорирует ошибку проверки существующего файла', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-cmenus-io-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = resolveCustomMenusPath(dir);
  const bytes = Buffer.from('{"version": 1, "menus": []}');
  fs.writeFileSync(filePath, bytes);
  const fsImpl = {
    ...fs,
    lstatSync(target) {
      if (target === filePath) throw Object.assign(new Error('Нет доступа'), { code: 'EACCES' });
      return fs.lstatSync(target);
    },
    openSync() { assert.fail('Временный файл не должен создаваться'); },
    renameSync() { assert.fail('Исходный файл не должен перезаписываться'); },
  };
  const existing = await readCustomMenus(dir, fsImpl);
  const result = await writeCustomMenus(dir, { version: 1, menus: [] }, fsImpl);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'CUSTOM_MENUS_IO_ERROR');
  assert.deepEqual(result, existing);
  assert.deepEqual(fs.readFileSync(filePath), bytes);
  assert.deepEqual(fs.readdirSync(dir), ['custom-menus.json']);
});
