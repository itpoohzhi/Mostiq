import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const VIEWPORTS = [
  { name: '900x700', width: 900, height: 700 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '1100x800', width: 1100, height: 800 },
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
    is_dm: false, unread: i % 3, status: 'needs_reply', focus_post_id: 'm2',
    preview: `Превью треда ${i + 1} для проверки compact/normal/wide`,
  }));
  const messages = [
    { id: 'm1', author: 'Иван', text: 'Проверьте длинный JSON в узком окне', ts: 1736935200000, user_id: 'u-ivan', is_me: false },
    { id: 'm2', author: 'Иван', text: LONG_JSON, ts: 1736935215000, user_id: 'u-ivan', is_me: false, reply_to_post_id: 'm1' },
    { id: 'm3', author: 'Александр', text: 'Подтверждаю, горизонтальный скролл окна 0px', ts: 1736935245000, user_id: 'u-me', is_me: true },
  ];
  const ui = { schema_version: 2, theme: 'mattermost-denim', appearance: { sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy', bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {} } };
  const workspace = { left_width: 260, right_width: 340, right_panel_open: true, active_right_tab: 'passport', rev: 0 };
  const hits = [{ thread_id: 't1', thread_title: 'Тред проверки вёрстки 1', message_id: 'm2', snippet: 'длинный JSON найден', ts: 1736935215000 }];
  return { threads, messages, ui, workspace, hits };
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
    if (p.startsWith('/settings/llm')) return json({ base_url: 'http://127.0.0.1:1234/v1', model: 'local', has_token: false, reasoning_effort: 'minimal', search_reasoning_effort: null });
    if (p === '/settings/notifications') return json({ settings: { default_silent: true, mention_override: true, mention_sound_enabled: true } });
    if (p.startsWith('/settings/ui/workspace')) {
      if (req.method() === 'PATCH') { Object.assign(state.workspace, req.postDataJSON() || {}); state.workspace.rev += 1; }
      return json({ settings: state.workspace, rev: state.workspace.rev });
    }
    if (p === '/settings/ui') {
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON() || {};
        if (typeof body.theme === 'string') state.ui.theme = body.theme;
        if (body.appearance && typeof body.appearance === 'object') state.ui.appearance = { ...state.ui.appearance, ...body.appearance };
      }
      return json({ settings: state.ui, capabilities: { schema: 2, overrides: true, presets: THEME_SEQUENCE }, rev: 1 });
    }
    if (p.startsWith('/search')) return json({ hits: state.hits, llm_fast_mode: true, llm_latency_ms: 19 });
    if (p.startsWith('/threads/')) {
      const id = p.split('/')[2] || 't1';
      return json({
        id, messages: state.messages, me_user_id: 'u-me', focus_post_id: 'm2', focus_found: true,
        passport: { thread_id: id, title: 'Проверка тем и раскладки', channel_name: 'sdk-dev', status: 'needs_reply', next_step: 'Открыть https://docs.example.test/guide', pains: ['Проверить ссылки'], owner: '@apvolkov' },
      });
    }
    if (p === '/teams') return json({ teams: [{ id: 'team-1', name: 'genai', display_name: 'GenAI', icon_monogram: 'GA', channels_count: 1, unread_count: 2 }] });
    if (p.startsWith('/threads/') && p.endsWith('/view') && req.method() === 'POST') return json({ ok: true, thread_id: p.split('/')[2] || 't1', channel_id: 'ch-1', team_id: 'team-1', unread_count: 0, was_unread: 1 });
    if (p === '/channels') {
      return json({
        channels: [{ id: 'ch-1', type: 'O', name: 'sdk-dev', display_name: 'sdk-dev', notify_enabled: 1, sound_enabled: 0, is_alert: 0, threads_count: state.threads.length, unread_count: 2 }],
        categories: [{ id: 'cat-1', team_id: 't-1', display_name: 'ОСНОВНЫЕ', type: 'custom', sort_order: 0, collapsed: false, channel_ids: ['ch-1'] }],
        categories_source: 'mm_ro',
      });
    }
    if (p === '/events/stream') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': keepalive\n\n' });
    return json({ ok: true });
  });
}

async function assertNoHorizontalOverflow(page, label) {
  const box = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
    innerW: window.innerWidth, scrollX: window.scrollX,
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
  if (!panelVisible) await page.getByTestId('edge-panel-grip').click();
  await page.locator('[data-testid="side-panel"]').getByRole('tab', { name: 'Настройки' }).click();
  await page.locator('[data-testid="theme-preset-grid"]').waitFor({ state: 'visible' });
}

async function checkDragResizeAndTrace(page, durationMs = 1500) {
  const splitter = page.locator('[data-testid="pane-splitter-left"]');
  if (!(await splitter.isVisible().catch(() => false))) return;
  const box = await splitter.boundingBox();
  if (!box) return;
  const x0 = box.x + box.width / 2;
  const y0 = box.y + box.height / 2;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  const steps = 12;
  const stepWait = Math.max(16, Math.round(durationMs / steps));
  for (let i = 1; i <= steps; i += 1) {
    const dx = Math.sin((i / steps) * Math.PI) * 70;
    await page.mouse.move(x0 + dx, y0);
    await page.waitForTimeout(stepWait);
  }
  await page.mouse.up();
  await waitFrames(page);
  await assertNoHorizontalOverflow(page, 'after-drag-resize');
}

async function checkCenterSearchAndPassport(page) {
  await page.locator('[data-testid="passport-external-link"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="nav-tab-search"]').click();
  const searchInput = page.locator('[data-testid="center-search-input"]');
  await searchInput.fill('JSON');
  await page.locator('[data-testid="search-hit-m2"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="search-hit-m2"]').click();
  await page.locator('[data-testid="search-return-bar"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="search-return-bar"] button').click();
  await page.locator('[data-testid="search-workspace"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="toggle-channels-btn"]').click();
  await page.locator('[data-testid="channel-tree"]').waitFor({ state: 'visible' });
}

async function checkSidebarToggleStability(page, cycles = 3) {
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
      if (Math.abs(after - before) > 1) throw new Error(`scrollTop drift on ${mode}: before=${before}, after=${after}`);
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
  const { baseUrl = '', screenshotsDir = '', mockApi = false, viewports = VIEWPORTS, dragDurationMs = 1500 } = options;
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
      await page.locator('[data-testid="slim-thread-header"]').waitFor({ state: 'visible' });
      if ((await page.locator('[data-testid="sticky-passport"]').count()) !== 0) {
        throw new Error('StickyPassport must not render');
      }
      if (i === 0) {
        const mentions = page.getByTestId('nav-tab-mentions');
        if (await mentions.getAttribute('aria-selected') !== 'true') throw new Error('UX-v19: mentions must be the default inbox tab');
        const removed = await page.locator('[data-testid="nav-tab-needs_reply"], [data-testid="nav-tab-muted"]').count();
        if (removed) throw new Error('UX-v19: removed inbox tabs must not render');
        await checkCenterSearchAndPassport(page);
      }
      const assertUxDensityAndLayout = async (p, label) => {
        const err = await p.evaluate((lbl) => {
          if (document.querySelector('section.notifications, [data-testid="notification-toast"]')) return `${lbl}: unexpected notification`;
          const hdr = document.querySelector('[data-testid="slim-thread-header"]');
          if (!hdr || hdr.getBoundingClientRect().height > 84) return `${lbl}: header > 84px`;
          if (hdr.getBoundingClientRect().height < 40) return `${lbl}: header < 40px`;
          const dot = document.querySelector('[data-testid="chat-header-dot-menu"]');
          if (!dot || getComputedStyle(dot).opacity !== '1') return `${lbl}: dot-menu opacity !== 1`;
          if (document.querySelector('[data-testid="triage-answered-btn"], [data-testid="header-summarize-btn"]')) return `${lbl}: TriageBar present`;
          const msgs = [...document.querySelectorAll('.message')];
          if (!msgs.length) return `${lbl}: no .message`;
          const widths = msgs.map((m) => m.getBoundingClientRect().width).filter((w) => w > 0);
          if (widths.some((w) => Math.abs(w - widths[0]) > 2)) return `${lbl}: non-uniform .message widths`;
          for (const msg of msgs) {
            const h = msg.querySelector('.message-header'), q = msg.querySelector('.reply-quote');
            if (h && q && h.getBoundingClientRect().top > q.getBoundingClientRect().top) return `${lbl}: header below quote`;
            const id = msg.querySelector('.message-ident'), meta = msg.querySelector('.message-meta-right');
            if (!id || !id.textContent.trim() || id.getBoundingClientRect().width <= 0) return `${lbl}: empty ident`;
            if (!meta) return `${lbl}: missing meta-right`;
            const mr = msg.getBoundingClientRect(), ir = id.getBoundingClientRect(), mtr = meta.getBoundingClientRect();
            if (Math.abs(mr.right - mtr.right) > 20 || Math.abs(ir.top - mtr.top) > 6) return `${lbl}: meta-right misaligned`;
          }
          const qb = document.querySelector('.message-body-wrap--quoted');
          if (qb && getComputedStyle(qb).borderTopWidth !== '1px') return `${lbl}: quoted borderTopWidth !== 1px`;
          return null;
        }, label);
        if (err) throw new Error(err);
      };
      if (i === 0 || i === 4) await assertUxDensityAndLayout(page, `vp-${vp.width}x${vp.height}`);
      await page.getByRole('tab', { name: 'Нужен ответ' }).click();
      if (vp.width >= 900) await checkDragResizeAndTrace(page, i === 0 ? dragDurationMs : 300);
      await openSettingsTab(page);
      await assertNoHorizontalOverflow(page, `${vp.name}:initial`);
      for (const themeId of THEME_SEQUENCE) {
        await page.locator(`[data-testid="theme-option-${themeId}"]`).click();
        await page.waitForFunction((id) => document.documentElement.dataset.theme === id, themeId);
        await assertNoHorizontalOverflow(page, `${vp.name}:${themeId}`);
        if (i === 0 || i === viewports.length - 1 || themeId === 'mattermost-denim') {
          await saveShot(page, screenshotsDir, `${vp.name}-${themeId}.png`);
        }
      }
      if (i === viewports.length - 1) await checkSidebarToggleStability(page, 3);
      await page.locator('[data-testid="side-panel"] [role="tab"]', { hasText: 'Паспорт' }).click();
    }
    await page.setViewportSize({ width: 820, height: 700 });
    await page.waitForFunction(() => document.querySelector('[data-testid="workspace-shell"]')?.getAttribute('data-layout') === 'drawer');
    await assertNoHorizontalOverflow(page, '820x700:drawer');
    await saveShot(page, screenshotsDir, '820x700-drawer.png');
    if (errors.length > 0) throw new Error(`Runtime errors detected:\n${errors.join('\n')}`);
  } finally {
    page.off?.('console', onConsole);
    page.off?.('pageerror', onPageError);
  }
}

function parseCliArgs(argv) {
  const out = { url: DEFAULT_URL, screenshotsDir: '', mock: false, dragMs: 10000 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mock') out.mock = true;
    else if (a.startsWith('--url=')) out.url = a.slice(6);
    else if (a === '--url' && argv[i + 1]) out.url = argv[++i];
    else if (a.startsWith('--screenshots-dir=')) out.screenshotsDir = a.slice(18);
    else if (a === '--screenshots-dir' && argv[i + 1]) out.screenshotsDir = argv[++i];
    else if (a.startsWith('--drag-ms=')) out.dragMs = Number(a.slice(10)) || 10000;
  }
  return out;
}

async function isCoreHealthy(baseUrl) {
  try { return (await fetch(new URL('/api/v1/health', baseUrl))).ok; } catch { return false; }
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const pw = await import('playwright').catch(() => null);
  if (!pw?.chromium) throw new Error('Playwright is not installed in this environment.');
  const browser = await pw.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const mockApi = args.mock || !(await isCoreHealthy(args.url));
    await runFeedThemesLayoutSpec(page, { baseUrl: args.url, screenshotsDir: args.screenshotsDir, mockApi, dragDurationMs: args.dragMs });
  } finally {
    await browser.close();
  }
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) main().catch((err) => { console.error(err); process.exit(1); });

export default runFeedThemesLayoutSpec;
