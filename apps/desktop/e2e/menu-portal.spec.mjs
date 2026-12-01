import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const VIEWPORTS = [
  { name: '1180x800', width: 1180, height: 800 },
  { name: '1440x900', width: 1440, height: 900 },
];

const DEFAULT_URL = process.env.MOSTIQ_E2E_URL || 'http://127.0.0.1:5273';
const MIN_EDGE_PADDING = 8;
const waitFrames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

function buildMockData() {
  const threads = Array.from({ length: 24 }, (_, i) => ({
    id: `t${i + 1}`, title: `Тред меню ${i + 1}`, channel_id: 'ch-1', channel_name: 'sdk-dev',
    is_dm: false, unread: i % 2, status: 'needs_reply', preview: `Превью треда ${i + 1}`,
  }));
  const messages = Array.from({ length: 24 }, (_, i) => ({
    id: `m${i + 1}`, author: i % 2 === 0 ? 'Иван' : 'Александр', user_id: i % 2 === 0 ? 'u-ivan' : 'u-me',
    is_me: i % 2 === 1, text: `Сообщение #${i + 1} для проверки портала меню у нижней границы`,
    ts: 1736935200000 + i * 30_000,
  }));
  const channels = Array.from({ length: 16 }, (_, i) => ({
    id: `ch-${i + 1}`, type: 'O', name: `channel-${i + 1}`, display_name: `Канал ${i + 1}`,
    notify_enabled: 1, sound_enabled: 0, is_alert: 0, threads_count: 4, unread_count: i % 2,
  }));
  const ui = { schema_version: 2, theme: 'mattermost-denim', appearance: { sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy', bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {} } };
  return { threads, messages, channels, ui };
}

export async function installMockApiRoutes(page, tracker = null) {
  const state = buildMockData();
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace(/^\/api\/v1/, '');
    if (tracker && req.method() !== 'GET') tracker.push(`${req.method()} ${p}`);
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (p === '/health') return json({ ok: true, port: 8787, data_dir: '/tmp/mostiq-e2e' });
    if (p === '/mm/session') return json({ mm_url: 'https://mm.example.test', has_session: true, status: 'connected' });
    if (p === '/me') return json({ id: 'u-me', username: 'apvolkov', display_name: 'Александр' });
    if (p.startsWith('/inbox')) return json({ threads: state.threads });
    if (p === '/notifications') return json({ notifications: [] });
    if (p.startsWith('/settings/llm')) return json({ base_url: 'http://127.0.0.1:1234/v1', model: 'local', auto_enrich_enabled: false });
    if (p === '/settings/notifications') return json({ settings: { default_silent: true, mention_override: true, mention_sound_enabled: true } });
    if (p === '/settings/ui') return json({ settings: state.ui, capabilities: { schema: 2, overrides: true }, rev: 1 });
    if (p.startsWith('/threads/')) {
      const id = p.split('/')[2] || 't1';
      return json({ id, messages: state.messages, me_user_id: 'u-me', passport: { thread_id: id, title: 'Портал меню', channel_id: 'ch-1', channel_name: 'sdk-dev', status: 'needs_reply', pains: [] } });
    }
    if (p === '/channels') return json({ channels: state.channels });
    if (p.startsWith('/channels/') && p.endsWith('/threads')) return json({ threads: state.threads.slice(0, 4) });
    if (p === '/events/stream') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': keepalive\n\n' });
    return json({ ok: true });
  });
}

async function assertMenuInViewport(menu, viewport, label) {
  const box = await menu.boundingBox();
  if (!box) throw new Error(`Menu boundingBox is null (${label})`);
  const right = viewport.width - (box.x + box.width);
  const bottom = viewport.height - (box.y + box.height);
  if (box.x < MIN_EDGE_PADDING || box.y < MIN_EDGE_PADDING || right < MIN_EDGE_PADDING || bottom < MIN_EDGE_PADDING) {
    throw new Error(`Menu clipped (${label}): x=${box.x}, y=${box.y}, right=${right}, bottom=${bottom}`);
  }
}

async function assertPortalAndFocus(page, label, checkLayer = false) {
  const res = await page.evaluate((needLayer) => {
    const layer = document.getElementById('mostiq-menu-layer');
    return {
      layerOk: !needLayer || Boolean(layer && layer.parentElement === document.body),
      focusOk: Boolean(document.activeElement && document.activeElement !== document.body),
    };
  }, checkLayer);
  if (!res.layerOk) throw new Error(`#mostiq-menu-layer not under document.body (${label})`);
  if (!res.focusOk) throw new Error(`Focus fell to document.body (${label})`);
}

async function assertDisabledNoOp(menu, tracker, label, required = true) {
  const disabled = menu.locator('[role="menuitem"][aria-disabled="true"]').first();
  if ((await disabled.count()) === 0) {
    if (required) throw new Error(`No aria-disabled menuitem found (${label})`);
    return;
  }
  const before = tracker.length;
  await disabled.click();
  if (!(await menu.isVisible())) throw new Error(`Menu closed on aria-disabled click (${label})`);
  if (tracker.length !== before) throw new Error(`Mutation triggered by aria-disabled click (${label})`);
}

async function toggleChannelsView(page) {
  const direct = page.locator('[data-testid="toggle-channels-btn"]');
  if (await direct.isVisible().catch(() => false)) { await direct.click(); return; }
  await page.locator('[data-testid="nav-tabs-more"]').click();
  await page.locator('[data-testid="toggle-channels-btn-overflow"]').click();
}

async function verifyScrolledBottomRowMenu(page, containerSel, triggerSel, vp, tracker, label, requireDisabled) {
  const host = page.locator(containerSel);
  await host.waitFor({ state: 'visible' });
  await host.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await waitFrames(page);
  const trigger = host.locator(triggerSel).last();
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const menu = page.locator('#mostiq-menu-layer [role="menu"]').first();
  await menu.waitFor({ state: 'visible' });
  await assertPortalAndFocus(page, label, true);
  await assertMenuInViewport(menu, vp, label);
  await assertDisabledNoOp(menu, tracker, label, requireDisabled);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  await assertPortalAndFocus(page, `${label}:esc`);
}

async function verifyHeaderMenuAndEscStack(page, vp, tracker) {
  await page.locator('[data-testid="chat-header-dot-menu"]').click();
  const root = page.locator('[data-testid="chat-header-dot-menu-surface"]');
  await root.waitFor({ state: 'visible' });
  await assertMenuInViewport(root, vp, `${vp.name}:header-root`);
  await assertDisabledNoOp(root, tracker, `${vp.name}:header-root`, true);
  await root.locator('[data-testid="menu-item-mute"]').click();
  const sub = page.locator('[data-testid="dot-submenu"]');
  await sub.waitFor({ state: 'visible' });
  await assertMenuInViewport(sub, vp, `${vp.name}:header-sub`);
  await page.keyboard.press('Escape');
  await sub.waitFor({ state: 'detached' });
  if (!(await root.isVisible())) throw new Error(`Root menu closed on first Escape (${vp.name})`);
  await assertPortalAndFocus(page, `${vp.name}:header-esc-1`);
  await page.keyboard.press('Escape');
  await root.waitFor({ state: 'detached' });
  await assertPortalAndFocus(page, `${vp.name}:header-esc-2`);
}

export async function runMenuPortalSpec(page, options = {}) {
  const { baseUrl = '', mockApi = false, viewports = VIEWPORTS } = options;
  const errors = [], mutations = [];
  const onConsole = (msg) => { if (msg.type?.() === 'error') errors.push(`console.error: ${msg.text()}`); };
  const onPageError = (err) => { errors.push(`pageerror: ${err?.message || String(err)}`); };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  try {
    if (mockApi) await installMockApiRoutes(page, mutations);
    for (let i = 0; i < viewports.length; i += 1) {
      const vp = viewports[i];
      await page.setViewportSize({ width: vp.width, height: vp.height });
      if (baseUrl && i === 0) await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await verifyScrolledBottomRowMenu(page, '[data-testid="message-feed-scroll"]', 'button.msg-dot-menu', vp, mutations, `${vp.name}:bottom-msg`, true);
      await verifyHeaderMenuAndEscStack(page, vp, mutations);
      await toggleChannelsView(page);
      await verifyScrolledBottomRowMenu(page, '[data-testid="channel-browser"]', 'button[data-testid^="channel-dot-menu-"]', vp, mutations, `${vp.name}:channel-row`, false);
      await toggleChannelsView(page);
    }
    if (errors.length > 0) throw new Error(`Runtime errors detected:\n${errors.join('\n')}`);
  } finally { page.off?.('console', onConsole); page.off?.('pageerror', onPageError); }
}

function parseCliArgs(argv) {
  const out = { url: DEFAULT_URL, mock: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--mock') out.mock = true;
    else if (argv[i].startsWith('--url=')) out.url = argv[i].slice(6);
    else if (argv[i] === '--url' && argv[i + 1]) out.url = argv[++i];
  }
  return out;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const pw = await import('playwright').catch(() => null);
  if (!pw?.chromium) throw new Error('Playwright is not installed; pass a Playwright/CDP page to runMenuPortalSpec(page, opts).');
  const browser = await pw.chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const healthy = await fetch(new URL('/api/v1/health', args.url)).then((r) => r.ok).catch(() => false);
    await runMenuPortalSpec(page, { baseUrl: args.url, mockApi: args.mock || !healthy });
  } finally { await browser.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
export default runMenuPortalSpec;
