import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const VIEWPORTS = [
  { name: '1180x800', width: 1180, height: 800 },
  { name: '1440x900', width: 1440, height: 900 },
];
export const THEME_SEQUENCE = [
  'mattermost-denim', 'mattermost-quartz', 'mattermost-onyx', 'sber-corporate', 'telegram-classic',
];
export const SIDEBAR_MODES = ['compact', 'normal', 'wide'];

const DEFAULT_URL = process.env.MOSTIQ_E2E_URL || 'http://127.0.0.1:5273';
const LONG_JSON = JSON.stringify({ service: 'mostiq', payload: 'x'.repeat(240), trace: 'seg/'.repeat(60) });

function buildMockData() {
  const threads = Array.from({ length: 28 }, (_, i) => ({
    id: `t${i + 1}`, title: `Тред проверки вёрстки ${i + 1}`, channel_name: 'sdk-dev',
    is_dm: false, unread: i % 3, status: 'needs_reply', preview: `Превью треда ${i + 1} для проверки compact/normal/wide`,
  }));
  const messages = [
    { id: 'm1', author: 'Иван', text: 'Проверьте длинный JSON в узком окне', ts: 1736935200000, user_id: 'u-ivan', is_me: false },
    { id: 'm2', author: 'Иван', text: LONG_JSON, ts: 1736935215000, user_id: 'u-ivan', is_me: false },
    { id: 'm3', author: 'Александр', text: 'Подтверждаю, горизонтальный скролл окна 0px', ts: 1736935245000, user_id: 'u-me', is_me: true },
  ];
  const ui = { schema_version: 2, theme: 'mattermost-denim', appearance: { sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy', bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {} } };
  return { threads, messages, ui };
}

export async function installMockApiRoutes(page) {
  const state = buildMockData();
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace(/^\/api\/v1/, '');
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (p === '/health') return json({ ok: true, port: 8787, data_dir: '/tmp/mostiq-e2e' });
    if (p === '/mm/session') return json({ mm_url: 'https://mm.example.test', has_session: true, status: 'connected' });
    if (p === '/me') return json({ id: 'u-me', username: 'apvolkov', display_name: 'Александр' });
    if (p.startsWith('/inbox')) return json({ threads: state.threads });
    if (p === '/notifications') return json({ notifications: [] });
    if (p.startsWith('/settings/llm')) return json({ base_url: 'http://127.0.0.1:1234/v1', model: 'local', has_token: false });
    if (p === '/settings/notifications') return json({ settings: { default_silent: true, mention_override: true, mention_sound_enabled: true } });
    if (p === '/settings/ui') {
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON() || {};
        if (typeof body.theme === 'string') state.ui.theme = body.theme;
        if (body.appearance && typeof body.appearance === 'object') state.ui.appearance = { ...state.ui.appearance, ...body.appearance };
      }
      return json({ settings: state.ui, capabilities: { schema: 2, overrides: true, presets: THEME_SEQUENCE }, rev: 1 });
    }
    if (p.startsWith('/threads/')) {
      const id = p.split('/')[2] || 't1';
      return json({ id, messages: state.messages, me_user_id: 'u-me', passport: { thread_id: id, title: 'Проверка тем и раскладки', channel_name: 'sdk-dev', status: 'needs_reply', pains: [] } });
    }
    if (p === '/channels') return json({ channels: [{ id: 'ch-1', type: 'O', name: 'sdk-dev', display_name: 'sdk-dev', notify_enabled: 1, sound_enabled: 0, is_alert: 0, threads_count: state.threads.length, unread_count: 1 }] });
    if (p === '/events/stream') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': keepalive\n\n' });
    return json({ ok: true });
  });
}

async function assertNoHorizontalOverflow(page, label) {
  const box = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    innerW: window.innerWidth,
    scrollX: window.scrollX,
  }));
  if (box.scrollW > box.innerW || box.scrollX !== 0) {
    throw new Error(`Horizontal overflow (${label}): scrollWidth=${box.scrollW}, innerWidth=${box.innerW}, scrollX=${box.scrollX}`);
  }
}

async function waitFrames(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function openSettingsTab(page) {
  const panelVisible = await page.locator('[data-testid="side-panel"]').isVisible().catch(() => false);
  if (!panelVisible) await page.getByRole('button', { name: 'Боковая панель' }).click();
  await page.locator('[data-testid="side-panel"]').getByRole('tab', { name: 'Настройки' }).click();
  await page.locator('[data-testid="theme-preset-grid"]').waitFor({ state: 'visible' });
}

async function checkSidebarToggleStability(page, cycles = 5) {
  const list = page.locator('.thread-list');
  const before = await list.evaluate((el) => {
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    if (max > 20) el.scrollTop = Math.min(120, max);
    return el.scrollTop;
  });
  for (let i = 0; i < cycles; i += 1) {
    for (const mode of SIDEBAR_MODES) {
      await page.locator(`[data-testid="knob-sidebar-${mode}"]`).click();
      await page.waitForFunction((m) => document.documentElement.dataset.sidebar === m, mode);
      await waitFrames(page);
      const after = await list.evaluate((el) => el.scrollTop);
      if (Math.abs(after - before) > 1) {
        throw new Error(`scrollTop drift on ${mode} (cycle ${i + 1}): before=${before}, after=${after}`);
      }
      await assertNoHorizontalOverflow(page, `sidebar:${mode}:c${i + 1}`);
    }
  }
}

async function saveShot(page, screenshotsDir, fileName) {
  if (!screenshotsDir) return;
  await mkdir(screenshotsDir, { recursive: true });
  await page.screenshot({ path: path.join(screenshotsDir, fileName), fullPage: false });
}

export async function runFeedThemesLayoutSpec(page, options = {}) {
  const { baseUrl = '', screenshotsDir = '', mockApi = false, viewports = VIEWPORTS } = options;
  const errors = [];
  const onConsole = (msg) => { if (msg.type?.() === 'error') errors.push(`console.error: ${msg.text()}`); };
  const onPageError = (err) => { errors.push(`pageerror: ${err?.message || String(err)}`); };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  try {
    if (mockApi) await installMockApiRoutes(page);
    for (let i = 0; i < viewports.length; i += 1) {
      const vp = viewports[i];
      await page.setViewportSize({ width: vp.width, height: vp.height });
      if (baseUrl && i === 0) await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.locator('[data-testid="message-feed-scroll"]').waitFor({ state: 'visible' });
      await openSettingsTab(page);
      await assertNoHorizontalOverflow(page, `${vp.name}:initial`);
      for (const themeId of THEME_SEQUENCE) {
        await page.locator(`[data-testid="theme-option-${themeId}"]`).click();
        await page.waitForFunction((id) => document.documentElement.dataset.theme === id, themeId);
        const checked = await page.locator(`[data-testid="theme-option-${themeId}"]`).getAttribute('aria-checked');
        if (checked !== 'true') throw new Error(`Theme ${themeId} not aria-checked`);
        await assertNoHorizontalOverflow(page, `${vp.name}:${themeId}`);
        await saveShot(page, screenshotsDir, `${vp.name}-${themeId}.png`);
      }
      await checkSidebarToggleStability(page, 5);
      const widthInput = page.locator('[data-testid="override-sidebar-w-input"]');
      await widthInput.fill('340');
      await widthInput.press('Enter');
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--sidebar-w') === '340px');
      await assertNoHorizontalOverflow(page, `${vp.name}:override`);
      await saveShot(page, screenshotsDir, `${vp.name}-override.png`);
      await page.locator('[data-testid="reset-preset-btn"]').click();
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--sidebar-w') === '');
      await assertNoHorizontalOverflow(page, `${vp.name}:reset`);
    }
    if (errors.length > 0) throw new Error(`Runtime errors detected:\n${errors.join('\n')}`);
  } finally {
    page.off?.('console', onConsole);
    page.off?.('pageerror', onPageError);
  }
}

function parseCliArgs(argv) {
  const out = { url: DEFAULT_URL, screenshotsDir: '', mock: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mock') out.mock = true;
    else if (a.startsWith('--url=')) out.url = a.slice(6);
    else if (a === '--url' && argv[i + 1]) out.url = argv[++i];
    else if (a.startsWith('--screenshots-dir=')) out.screenshotsDir = a.slice(18);
    else if (a === '--screenshots-dir' && argv[i + 1]) out.screenshotsDir = argv[++i];
  }
  return out;
}

async function isCoreHealthy(baseUrl) {
  try {
    const res = await fetch(new URL('/api/v1/health', baseUrl));
    return res.ok;
  } catch { return false; }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const pw = await import('playwright').catch(() => null);
  if (!pw?.chromium) throw new Error('Playwright is not installed in this environment.');
  const browser = await pw.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const mockApi = args.mock || !(await isCoreHealthy(args.url));
    await runFeedThemesLayoutSpec(page, { baseUrl: args.url, screenshotsDir: args.screenshotsDir, mockApi });
  } finally {
    await browser.close();
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) main().catch((err) => { console.error(err); process.exit(1); });

export default runFeedThemesLayoutSpec;
