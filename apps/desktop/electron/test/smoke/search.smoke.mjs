// UI-smoke UX-v18 REQ-03: поиск по центру, Corner Anchoring карточки и честная панель LLM-ассистента. Read-only.
import assert from 'node:assert/strict';

const WAIT = { timeout: 15_000 };

/** @param {import('playwright').Page} page @param {Record<string, unknown>} [_ctx] контекст общего раннера smoke */
export default async function searchSmoke(page, _ctx = {}) {
  await page.locator('[data-testid="center-workspace"], .app-shell').first().waitFor(WAIT);
  const modal = page.locator('[data-testid="settings-modal"]');
  if (await modal.isVisible()) {
    await page.keyboard.press('Escape');
    await modal.waitFor({ ...WAIT, state: 'hidden' });
  }
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
  const workspace = page.locator('[data-testid="search-workspace"]');
  await workspace.waitFor(WAIT);

  // Фаза 1: FTS приходит без участия LLM — карточка с хитом появляется сразу.
  await page.locator('[data-testid="center-search-input"]').fill('smoke');
  const group = workspace.locator('[data-testid="search-group"]').first();
  await group.waitFor(WAIT);
  const hit = group.locator('.search-hit').first();
  await hit.waitFor(WAIT);

  // Corner Anchoring: .search-group .search-hit не должен терять колонку/stretch из-за общих стилей кнопок.
  const layout = await hit.evaluate((el) => {
    const css = getComputedStyle(el);
    return { display: css.display, direction: css.flexDirection, align: css.alignItems };
  });
  assert.deepEqual(layout, { display: 'flex', direction: 'column', align: 'stretch' }, 'раскладка .search-hit нарушена');

  // Фаза 2: при включённом ассистенте над результатами появляется статус (спиннер/ответ/причина) и FTS не пропадает.
  const llmToggle = workspace.locator('[data-testid="center-search-llm"]');
  if (await llmToggle.isEnabled()) {
    if (!(await llmToggle.isChecked())) await llmToggle.check();
    const panel = workspace.locator('.search-llm').first();
    await panel.waitFor({ state: 'attached', timeout: 40_000 });
    const text = (await panel.textContent()) ?? '';
    assert.match(text, /LLM-ассистент/, 'панель ассистента без заголовка/статуса');
    if (/недоступен/.test(text)) assert.match(text, /недоступен: .+\./, 'причина недоступности не раскрыта');
    assert.ok(await group.isVisible(), 'FTS-результаты скрыты из-за LLM');
  }
}
