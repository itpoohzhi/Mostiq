// UI-smoke UX-v18 REQ-04: статус индексатора (mode/degraded/worker/FTS) и строка в настройках. Read-only, без MM-сессии.
import assert from 'node:assert/strict';

const WAIT = { timeout: 15_000 };
const PHASES = new Set(['idle', 'discovery', 'backfill', 'incremental', 'paused', 'waiting_session', 'error', 'stopped', 'running', 'degraded']);

/** @param {import('playwright').Page} page @param {{ pageErrors?: string[] }} [ctx] контекст общего раннера smoke */
export default async function indexerSmoke(page, ctx = {}) {
  await page.locator('header.topbar').first().waitFor(WAIT);

  // 1) Статус Core: честные счётчики и новые поля (REQ-04). Seed-БД создана через миграции → FTS 1:1 на триггерах.
  const status = await page.evaluate(() => window.mmApi.request('/indexer/status'));
  assert.ok(PHASES.has(status.phase), `неизвестная phase индексатора: ${status.phase}`);
  assert.ok(['backfill', 'incremental', 'idle'].includes(status.mode), `mode: ${status.mode}`);
  assert.equal(typeof status.worker_alive, 'boolean');
  assert.equal(typeof status.degraded_channels, 'number');
  assert.ok(status.done_channels <= status.total_channels, 'done_channels не может превышать total_channels');
  assert.equal(status.fts_sync_ok, true, 'FTS должен быть 1:1 с posts (триггеры v4)');
  assert.equal(status.fts_rows, status.posts_count, 'fts_rows != posts_count');
  if (status.degraded_channels > 0 || status.done_channels < status.total_channels) {
    assert.ok(status.percent < 100, '100% допустимо только при done === total и degraded === 0');
  }

  // 2) Настройки → «Фоновая индексация»: строка расширенного статуса.
  const modal = page.locator('[data-testid="settings-modal"]');
  try {
    await page.locator('[aria-label="Настройки"]').first().click();
    const toggle = page.locator('[data-testid="indexer-accordion-toggle"]');
    await toggle.waitFor(WAIT);
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const line = page.locator('[data-testid="indexer-status-v18"]');
    await line.waitFor(WAIT);
    const text = (await line.textContent()) ?? '';
    assert.match(text, /Режим: .+ · Каналов: \d+\/\d+ \(\d+%\)/, `строка статуса индексатора: ${text}`);
    assert.match(text, /Воркер: (активен|не запущен)/);
  } finally {
    if (await modal.isVisible()) {
      await page.keyboard.press('Escape');
      await modal.waitFor({ ...WAIT, state: 'hidden' });
    }
  }

  // 3) Minimal Chrome и отсутствие ошибок страницы, связанных с индексатором.
  const topbarButtons = await page.evaluate(() => document.querySelectorAll('header.topbar button').length);
  assert.equal(topbarButtons, 0, `header.topbar button: ${topbarButtons}`);
  const bad = (ctx.pageErrors ?? []).filter((m) => /indexer|index\.progress|worker/i.test(String(m)));
  assert.deepEqual(bad, [], 'ошибки страницы, связанные с индексатором');
}
