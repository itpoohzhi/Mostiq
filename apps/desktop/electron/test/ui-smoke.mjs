#!/usr/bin/env node
// Read-only Playwright _electron.launch() UI-smoke для @mostiq/desktop.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, '../..');
const repoRoot = resolve(desktopDir, '../..');
const require = createRequire(import.meta.url);

function loadPlaywrightElectron() {
  const candidates = [
    'playwright',
    'playwright-core',
    '/opt/homebrew/lib/node_modules/playwright',
    '/opt/homebrew/lib/node_modules/playwright-core',
    '/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright',
    '/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright-core',
  ];
  for (const id of candidates) {
    try {
      const mod = require(id);
      if (mod?._electron?.launch) return mod._electron;
    } catch {
      // пробуем следующий путь
    }
  }
  throw new Error('Playwright (_electron) не найден ни локально, ни в /opt/homebrew/lib/node_modules');
}

function resolveElectronBinary() {
  const localBin = join(repoRoot, 'node_modules', '.bin', 'electron');
  if (existsSync(localBin)) return localBin;
  const desktopBin = join(desktopDir, 'node_modules', '.bin', 'electron');
  if (existsSync(desktopBin)) return desktopBin;
  return require('electron');
}

function getFreeLoopbackPort() {
  return new Promise((resolvePort, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

async function run() {
  const distIndex = join(desktopDir, 'dist', 'index.html');
  if (!existsSync(distIndex)) {
    throw new Error(`Не найден ${distIndex}; сначала выполните npm --prefix apps/desktop run build`);
  }

  const _electron = loadPlaywrightElectron();
  const executablePath = resolveElectronBinary();
  const port = await getFreeLoopbackPort();
  const tempRoot = mkdtempSync(join(tmpdir(), 'mostiq-ui-smoke-'));
  const dataDir = join(tempRoot, 'core-data');
  const userDataDir = join(tempRoot, 'electron-user-data');
  const pageErrors = [];
  let app = null;

  try {
    app = await _electron.launch({
      executablePath,
      cwd: desktopDir,
      args: ['.', `--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        MM_CLIENT_DATA_DIR: dataDir,
        MM_CORE_PORT: String(port),
        VITE_DEV_SERVER_URL: '',
      },
      timeout: 30_000,
    });

    const page = await app.firstWindow();
    page.on('pageerror', (err) => pageErrors.push(err?.message || String(err)));

    await page.waitForSelector('.topbar', { timeout: 20_000 });

    const topbarButtons = await page.evaluate(() => document.querySelectorAll('header.topbar button').length);
    assert.equal(topbarButtons, 0, `Ожидалось 0 <button> в header.topbar, получено: ${topbarButtons}`);

    const brandText = await page.locator('header.topbar .brand').innerText();
    assert.ok(brandText.includes('GIGA MostIQ'), `Бренд должен содержать GIGA MostIQ, получено: ${brandText}`);
    assert.ok(brandText.includes('МостИк'), `Бренд должен содержать МостИк, получено: ${brandText}`);

    await page.locator('[data-testid="topbar-settings-gear"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { state: 'visible', timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="settings-modal"]', { state: 'detached', timeout: 5_000 });

    const sideTabs = await page.locator('[data-testid="side-panel"] [role="tab"]').allInnerTexts();
    assert.ok(sideTabs.some((t) => t.includes('Паспорт')), `Отсутствует вкладка Паспорт: ${JSON.stringify(sideTabs)}`);
    assert.ok(sideTabs.some((t) => t.includes('Чат с моделью')), `Отсутствует вкладка Чат с моделью: ${JSON.stringify(sideTabs)}`);
    assert.ok(!sideTabs.some((t) => t.includes('Настройки')), `В SidePanel не должно быть вкладки Настройки: ${JSON.stringify(sideTabs)}`);

    assert.deepEqual(pageErrors, [], `Обнаружены неперехваченные pageerror: ${pageErrors.join('; ')}`);
    console.log(`ui-smoke: PASS (port=${port}, topbarButtons=${topbarButtons}, sideTabs=${JSON.stringify(sideTabs)})`);
  } finally {
    if (app) {
      await app.close().catch(() => {});
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('ui-smoke: FAIL', err);
  process.exit(1);
});
