#!/usr/bin/env node
// Read-only Playwright _electron.launch() UI-smoke для @mostiq/desktop.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
    const { openDatabase } = await import(pathToFileURL(join(repoRoot, 'packages/mostiq-core/src/db.js')).href);
    const { db } = openDatabase({ dataDir });
    const now = Date.now();
    db.prepare("INSERT INTO teams (id, name, display_name) VALUES ('t1', 'team', 'Team')").run();
    db.prepare("INSERT INTO channels (id, team_id, type, name, display_name) VALUES ('c1', 't1', 'O', 'dev', 'dev')").run();
    db.prepare("INSERT INTO users (id, username) VALUES ('u1', 'alice')").run();
    db.prepare("INSERT INTO threads (id, channel_id, root_post_id, author_id, title, reply_count, first_post_at, last_post_at, unread_count, updated_at, is_following, explicit_follow) VALUES ('th1', 'c1', 'p1', 'u1', 'Smoke Thread', 1, ?, ?, 1, ?, 1, 1)").run(now, now, now);
    db.prepare("INSERT INTO posts (id, thread_id, channel_id, user_id, create_at, update_at, message, message_lower) VALUES ('p1', 'th1', 'c1', 'u1', ?, ?, 'Hello smoke', 'hello smoke')").run(now, now);
    db.close();

    app = await _electron.launch({
      executablePath,
      cwd: desktopDir,
      args: ['.', `--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        MOSTIQ_HEADLESS_SMOKE: '1',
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

    const brandInfo = await page.evaluate(() => ({
      logoCount: document.querySelectorAll('header.topbar .brand img').length,
      full: document.querySelector('header.topbar .brand')?.textContent?.trim() ?? '',
    }));
    assert.equal(brandInfo.logoCount, 0, 'TopBar должен содержать только текстовый бренд');
    assert.equal(await page.title(), 'GIGA MostIQ — МостИк');
    assert.equal(brandInfo.full, 'GIGA MostIQ МостИк');
    assert.ok(brandInfo.full.includes('GIGA MostIQ'), `Бренд должен содержать GIGA MostIQ, получено: ${brandInfo.full}`);
    assert.ok(!/ultra/i.test(brandInfo.full), `Бренд не должен содержать Ultra, получено: ${brandInfo.full}`);
    assert.ok(brandInfo.full.includes('МостИк'), `Бренд должен содержать МостИк, получено: ${brandInfo.full}`);

    await page.locator('[data-testid="topbar-settings-gear"]').click();
    await page.waitForSelector('[data-testid="settings-modal"]', { state: 'visible', timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="settings-modal"]', { state: 'detached', timeout: 5_000 });

    const threadsTab = page.locator('[role="tab"]', { hasText: 'Треды' }).first();
    if (await threadsTab.isVisible().catch(() => false)) {
      await threadsTab.click();
    } else {
      const moreBtn = page.locator('[data-testid="nav-tabs-more"]');
      if (await moreBtn.isVisible().catch(() => false)) {
        await moreBtn.click();
        await page.locator('[data-testid="nav-tabs-overflow-menu"] [role="menuitem"]', { hasText: 'Треды' }).first().click();
      }
    }
    const allFilter = page.locator('[data-testid="thread-filter-tabs"] [data-filter="all"]').first();
    if (await allFilter.isVisible().catch(() => false)) await allFilter.click();
    await page.locator('[data-row-key="th1"] .rail-row__open, .thread-item .rail-row__open').first().click({ timeout: 15_000 });

    const sideTabs = await page.locator('[data-testid="side-panel"] [role="tab"]').allInnerTexts();
    assert.ok(sideTabs.some((t) => t.includes('Паспорт')), `Отсутствует вкладка Паспорт: ${JSON.stringify(sideTabs)}`);
    assert.ok(sideTabs.some((t) => t.includes('Чат с моделью')), `Отсутствует вкладка Чат с моделью: ${JSON.stringify(sideTabs)}`);
    assert.ok(!sideTabs.some((t) => t.includes('Настройки')), `В SidePanel не должно быть вкладки Настройки: ${JSON.stringify(sideTabs)}`);

    // Вкладка «Чат с моделью»: композер прижат к низу панели, быстрые подсказки видны.
    await page.locator('[data-testid="side-panel"] [role="tab"]', { hasText: 'Чат с моделью' }).first().click();
    await page.waitForSelector('.ice-composer', { state: 'visible', timeout: 10_000 });
    await page.waitForSelector('[data-testid="chat-input"]', { state: 'visible', timeout: 5_000 });
    const geometry = await page.evaluate(() => {
      const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
      return {
        panel: rect('[data-testid="side-panel"]') ?? rect('.side-panel'),
        messages: rect('[data-testid="chat-messages"]'),
        composer: rect('.ice-composer'),
        quick: document.querySelectorAll('.ice-quick-prompts .ice-prompt-chip').length,
        quickVisible: Array.from(document.querySelectorAll('.ice-quick-prompts .ice-prompt-chip')).some((el) => el.getBoundingClientRect().height > 0),
        topbarButtons: document.querySelectorAll('header.topbar button').length,
      };
    });
    assert.ok(geometry.panel && geometry.composer, `Нет геометрии панели/композера: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.composer.bottom >= geometry.panel.bottom - 36, `Композер не прижат к низу панели: ${JSON.stringify(geometry)}`);
    if (geometry.messages) assert.ok(geometry.composer.top >= geometry.messages.top, `Композер выше области сообщений: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.quick > 0 && geometry.quickVisible, `Быстрые подсказки (.ice-quick-prompts / .ice-chip) не видны: ${JSON.stringify(geometry)}`);
    assert.equal(geometry.topbarButtons, 0, `После переключения вкладки в header.topbar появились <button>: ${geometry.topbarButtons}`);

    const pluginDir = join(here, 'smoke');
    if (existsSync(pluginDir)) {
      const ctx = { app, repoRoot, desktopDir, tempRoot, dataDir, userDataDir, port, pageErrors };
      for (const name of readdirSync(pluginDir).filter((file) => file.endsWith('.smoke.mjs')).sort()) {
        const plugin = await import(pathToFileURL(join(pluginDir, name)).href);
        assert.equal(typeof plugin.default, 'function', `${name}: ожидается export default async (page, ctx)`);
        await plugin.default(page, ctx);
      }
    }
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
