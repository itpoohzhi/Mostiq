#!/usr/bin/env node
// Быстрый статический префлайт-гейт инвариантов Mostiq (+ опционально --with-tests).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);
// Точечные потолки LOC: исключения вверх и UX-храповики вниз.
const LOC_ALLOWLIST = new Map([
  ['apps/desktop/src/api/types.ts', 300],
  ['packages/mostiq-core/src/api-presence.js', 305],
  ['apps/desktop/src/components/chat/IceChatComposer.tsx', 200],
]);
const CSS_LOC_CAPS = new Map([
  ['apps/desktop/src/styles/topbar-profile.css', 180],
  ['apps/desktop/src/styles/indexer-pill.css', 150],
  ['apps/desktop/src/side-panel.css', 295],
  ['apps/desktop/src/styles/agent-chat.css', 260],
]);
const GUARDED_CSS = [
  'apps/desktop/electron/toast-css.mjs',
  'apps/desktop/src/components/composer/composer.css',
  'apps/desktop/src/styles/attachments.css',
  'apps/desktop/src/styles/indexer-pill.css',
  'apps/desktop/src/side-panel.css',
  'apps/desktop/src/styles/topbar-profile.css',
  'apps/desktop/src/styles/settings-modal.css',
  'apps/desktop/src/styles/agent-chat.css',
  'apps/desktop/src/styles/search.css',
  'apps/desktop/src/styles/wallpaper-palettes.css',
  'apps/desktop/src/styles/topbar-index.css',
  'apps/desktop/src/components/settings/custom-menus.css',
];
// Композиция поиска: карточка результата — единственный владелец разметки и стилей.
const SEARCH_IMPORT_CONTRACT = [
  ['SearchWorkspace.tsx', 'SearchResultCard'],
  ['SearchDialog.tsx', 'SearchResultCard'],
  ['SearchResultCard.tsx', 'styles/search.css'],
];
const CORE_WRITE_ALLOWLIST = new Set([
  'mm-ro.js',
  'mm-send.js',
  'mm-reactions.js',
  'mm-presence.js',
  'mm-sidebar.js',
]);
const HEX_RGB_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\(/;
const RO_BATCH_API_RE = /\/api\/v4\/users\/(?:status\/)?ids\b/;
const WRITE_VERB_RE = /['"`](POST|PUT|DELETE)['"`]|method\s*:\s*[^,\n}]*\b(POST|PUT|DELETE)\b/;

const toPosix = (p) => p.split(sep).join('/');
const readRel = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

function walkFiles(relDir, filterFn, out = []) {
  const abs = join(ROOT, relDir);
  if (!existsSync(abs)) return out;
  for (const ent of readdirSync(abs, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = join(abs, ent.name);
    if (ent.isDirectory()) walkFiles(toPosix(relative(ROOT, full)), filterFn, out);
    else if (ent.isFile() && filterFn(toPosix(relative(ROOT, full)))) out.push(toPosix(relative(ROOT, full)));
  }
  return out;
}

function checkLoc(failures) {
  const pkgSrc = [];
  if (existsSync(join(ROOT, 'packages'))) {
    for (const pkg of readdirSync(join(ROOT, 'packages'), { withFileTypes: true })) {
      if (!pkg.isDirectory()) continue;
      const srcDir = `packages/${pkg.name}/src`;
      if (existsSync(join(ROOT, srcDir))) {
        for (const ent of readdirSync(join(ROOT, srcDir), { withFileTypes: true })) {
          if (ent.isFile() && ent.name.endsWith('.js')) pkgSrc.push(`${srcDir}/${ent.name}`);
        }
      }
    }
  }
  const desktopFiles = [
    ...walkFiles('apps/desktop/src', (p) => /\.(ts|tsx|js|mjs|cjs)$/.test(p)),
    ...walkFiles('apps/desktop/electron', (p) => /\.(ts|tsx|js|mjs|cjs)$/.test(p)),
  ];
  for (const rel of [...pkgSrc, ...desktopFiles]) {
    const cap = LOC_ALLOWLIST.get(rel) ?? 300;
    const loc = readRel(rel).replace(/\n$/, '').split('\n').length;
    if (loc > cap) failures.push(`LOC cap exceeded: ${rel} (${loc} > ${cap})`);
  }
  for (const [rel, cap] of CSS_LOC_CAPS) {
    if (!existsSync(join(ROOT, rel))) continue;
    const loc = readRel(rel).replace(/\n$/, '').split('\n').length;
    if (loc > cap) failures.push(`CSS LOC cap exceeded: ${rel} (${loc} > ${cap})`);
  }
}

function checkAntiButtonAndTopbar(failures) {
  const topBar = stripComments(readRel('apps/desktop/src/components/TopBar.tsx'));
  if (/<button\b/.test(topBar)) failures.push('TopBar.tsx contains <button JSX tag (header.topbar button must be 0)');
  if (/<button\b/.test(stripComments(readRel('apps/desktop/src/components/IndexerPill.tsx')))) {
    failures.push('R-UI-01: IndexerPill.tsx contains <button JSX tag');
  }

  const profileMenuTopbar = stripComments(readRel('apps/desktop/src/components/status/TopBarProfileMenu.tsx').split('createPortal(')[0]);
  if (/<button\b/.test(profileMenuTopbar)) failures.push('TopBarProfileMenu.tsx topbar subtree contains <button JSX tag');

  const passport = readRel('apps/desktop/src/components/PassportPanel.tsx');
  if (/<PassportLinksText\b/.test(passport) && !/<PassportLinksText[^>]*interactive=\{false\}/.test(passport)) {
    failures.push('PassportPanel.tsx title must keep interactive={false}');
  }

  const globalFeed = readRel('apps/desktop/src/components/feed/GlobalFeedView.tsx');
  const bubble = readRel('apps/desktop/src/components/feed/MessageBubble.tsx');
  const feedCss = readRel('apps/desktop/src/styles/global-feed.css');
  if (!globalFeed.includes('channelBadge') || !bubble.includes('global-feed-channel') || !/button\.global-feed-channel\s*\{[^}]*background:\s*transparent/.test(feedCss)) {
    failures.push('GlobalFeedView must render .global-feed-channel as transparent text link');
  }
}

function checkUx20Ratchet(failures) {
  for (const [file, sentinel] of [
    ['components/nav/ThreadList.tsx', 'threads-load-more-sentinel'],
    ['components/feed/GlobalFeedView.tsx', 'global-feed-load-more-sentinel'],
    ['components/feed/ThreadOrContext.tsx', 'feed-load-after-sentinel'],
  ]) {
    const source = readRel(`apps/desktop/src/${file}`);
    if (!source.includes(sentinel) || /threads-load-more-btn|feed-load-after-btn|Загрузить ещё|Загрузить новее/.test(source)) failures.push(`R-NO-LOAD-BTN-01: ${file}`);
  }
  if (/threads-load-more-btn/.test(readRel('apps/desktop/src/App.tsx'))) failures.push('R-NO-LOAD-BTN-01: App.tsx');
  for (const row of ['ThreadRow', 'TopicRow']) {
    if (!readRel(`apps/desktop/src/components/nav/${row}.tsx`).includes('<ThreadAvatar')) failures.push(`R-AVATAR-BOT-01: ${row}`);
  }
  const filter = readRel('packages/mostiq-core/src/global-feed.js');
  for (const field of ["COALESCE(p.channel_id, '') NOT IN", "COALESCE(p.user_id, '') NOT IN"]) if (!filter.includes(field)) failures.push(`R-FEED-EXCLUDE-01: ${field}`);
  if (HEX_RGB_RE.test(readRel('apps/desktop/src/styles/global-feed.css'))) failures.push('R-FEED-EXCLUDE-01: raw color');
}

function checkGuardedCss(failures) {
  for (const rel of GUARDED_CSS) {
    // Файл может приземлиться соседней волной —.guardим только существующие поверхности.
    if (!existsSync(join(ROOT, rel))) continue;
    const isPaletteTokens = rel.endsWith('/wallpaper-palettes.css');
    const lines = stripComments(readRel(rel)).split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (isPaletteTokens && /^\s*--feed-wallpaper-(?:bg|gradient)\s*:/.test(lines[i])) continue;
      if (HEX_RGB_RE.test(lines[i])) failures.push(`Raw hex/rgb literal in ${rel}:${i + 1}`);
    }
  }
}

// BRAND-NO-ULTRA: маркер в AGENTS.md + утверждённые ассеты логотипа и Dock-иконки.
function checkBrandRatchet(failures) {
  if (!readRel('AGENTS.md').includes('BRAND-NO-ULTRA')) {
    failures.push('AGENTS.md must document the BRAND-NO-ULTRA ratchet');
  }
}

// Каждый модуль подключается ровно один раз; ошибка контракта закрывает гейт.
async function checkPlugins(failures) {
  const libDir = join(ROOT, 'scripts/lib');
  for (const name of readdirSync(libDir).filter((file) => file.endsWith('-invariants.mjs')).sort()) {
    try {
      const plugin = await import(pathToFileURL(join(libDir, name)).href);
      if (typeof plugin.check !== 'function') throw new Error('missing export check(rootDir)');
      const issues = await plugin.check(ROOT);
      if (!Array.isArray(issues)) throw new Error('check(rootDir) must return an array');
      for (const issue of issues) {
        failures.push(typeof issue === 'string' ? issue : JSON.stringify(issue));
      }
    } catch (error) {
      failures.push(`${name}: ${error.message}`);
    }
  }
}

function checkSearchComposition(failures) {
  const tsxFiles = walkFiles('apps/desktop/src', (p) => p.endsWith('.tsx'));
  for (const [fileName, needle] of SEARCH_IMPORT_CONTRACT) {
    const rel = tsxFiles.find((p) => p.endsWith(`/${fileName}`));
    if (!rel) continue;
    if (!stripComments(readRel(rel)).includes(needle)) {
      failures.push(`${fileName} must import ${needle}`);
    }
  }
}

function checkCoreReadOnly(failures) {
  const coreFiles = walkFiles('packages/mostiq-core/src', (p) => p.endsWith('.js'));
  for (const rel of coreFiles) {
    const name = rel.split('/').pop();
    if (CORE_WRITE_ALLOWLIST.has(name)) continue;
    const clean = stripComments(readRel(rel));
    const lines = clean.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const windowText = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 3)).join(' ');
      if (!lines[i].includes('/api/v4/')) continue;
      if (RO_BATCH_API_RE.test(lines[i]) || windowText.includes('assertConfirmedMmWrite(')) continue;
      if (WRITE_VERB_RE.test(windowText)) {
        failures.push(`Non-allowlisted /api/v4/ write in ${rel}:${i + 1}`);
      }
    }
  }
}

// R-TOAST-01 / R-NAV-01 / R-FEED-JUMP-01 / R-COMPOSER-01.
function checkUx19Ratchet(failures) {
  const rules = ['R-TOAST-01', 'R-NAV-01', 'R-UNREAD-01', 'R-CRT-01', 'R-SEARCH-LLM-01', 'R-FEED-JUMP-01', 'R-COMPOSER-01'];
  for (const rule of rules) if (!readRel('AGENTS.md').includes(rule)) failures.push(`Missing ratchet ${rule}`);
  const css = readRel('apps/desktop/electron/toast-css.mjs').replace(/\$\{[^}]+\}/g, '0');
  if (!/\.title \{[^}]*-webkit-line-clamp:\s*2[^}]*white-space:\s*normal/.test(css)
    || !/\.toast-nav \{[^}]*flex-direction:\s*column/.test(css)) failures.push('R-TOAST-01: title and metadata must wrap independently');
  const tabs = readRel('apps/desktop/src/api/types.ts').match(/export const TABS[^=]*= \[([\s\S]*?)\];/)?.[1] ?? '';
  const keys = [...tabs.matchAll(/key: '([^']+)'/g)].map((match) => match[1]);
  if (keys.join(',') !== 'threads,mentions,active,todo') failures.push('R-NAV-01: invalid inbox tabs');
  const model = readRel('apps/desktop/src/components/nav/navTabsModel.ts');
  if (!model.includes("DEFAULT_UI_TAB: TabKey = 'mentions'")) failures.push('R-NAV-01: mentions must be the default');
  const toolbar = readRel('apps/desktop/src/components/composer/composer.css');
  if (!/\.composer-toolbar\s*\{[^}]*min-height: 40px/.test(toolbar)
    || !/\.composer-tool-btn\s*\{[^}]*min-width: 36px;[^}]*height: 36px/.test(toolbar)) failures.push('R-COMPOSER-01: formatting controls too small');
  for (const rel of walkFiles('packages/mostiq-core/src', (p) => /(?:^|\/)(?:schema-semantic|semantic-[^/]+)\.js$/.test(p))) {
    if (/\bposts_fts\b/.test(stripComments(readRel(rel)))) failures.push(`R-IDX-01: ${rel} must not reference posts_fts`);
  }
}

function checkUx22Ratchet(failures) {
  for (const rule of ['R-PIN-01', 'R-MENU-RU-01', 'R-CUSTOM-MENU-01', 'R-NAV-RAIL-01', 'R-UPDATER-01']) {
    if (!readRel('AGENTS.md').includes(rule)) failures.push(`Missing ratchet ${rule}`);
  }
  const menuSrc = readRel('apps/desktop/electron/menu.mjs');
  for (const forbidden of ['editMenu', 'windowMenu', 'services', 'appMenu', 'Hide ', 'Show All', 'Quit ']) {
    if (menuSrc.includes(forbidden)) failures.push(`R-MENU-RU-01: forbidden English menu token "${forbidden}" in menu.mjs`);
  }
  for (const required of ['Giga MostIQ', 'Правка', 'Окно', 'Проверить обновления…']) {
    if (!menuSrc.includes(required)) failures.push(`R-MENU-RU-01: missing Russian menu label "${required}" in menu.mjs`);
  }
  const customMenusTsx = stripComments(readRel('apps/desktop/src/components/settings/CustomMenusSection.tsx'));
  if (HEX_RGB_RE.test(customMenusTsx)) failures.push('R-CUSTOM-MENU-01: raw color literal in CustomMenusSection.tsx');
  const updaterSrc = stripComments(readRel('apps/desktop/electron/updater.mjs'));
  if (/exec(?:Impl)?\(['"]ditto['"]/.test(updaterSrc) || !updaterSrc.includes('/usr/bin/ditto')) {
    failures.push('R-UPDATER-01: updater.mjs must use /usr/bin/ditto');
  }
  const installSrc = stripComments(readRel('apps/desktop/electron/updater-install.mjs'));
  for (const bin of ['ditto', 'codesign', 'xattr']) {
    if (new RegExp(`exec\\(['"]${bin}['"]`).test(installSrc) || !installSrc.includes(`/usr/bin/${bin}`)) {
      failures.push(`R-UPDATER-01: updater-install.mjs must use /usr/bin/${bin}`);
    }
  }
}

function runWithTests() {
  const steps = [
    ['node', ['--test', 'packages/mostiq-core/test/inbox-focus-ro.test.js', 'apps/desktop/electron/test/toast-layout-v19.test.mjs']],
    ['npx', ['--prefix', 'apps/desktop', 'vitest', 'run', '--root', 'apps/desktop',
      'src/test/topbar-team-auth.test.tsx',
      'src/test/toast-security.test.ts',
      'src/test/ux-v19-nav.test.tsx',
      'src/test/ux-v19-feed-jump-and-toolbar.test.tsx',
      'src/test/style-gates-v10.test.ts',
      'src/styles/zones-rules.test.ts',
    ]],
  ];
  for (const [cmd, args] of steps) {
    const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
    if (res.status !== 0) return res.status ?? 1;
  }
  return 0;
}

const t0 = performance.now();
const failures = [];
checkLoc(failures);
checkAntiButtonAndTopbar(failures);
checkUx20Ratchet(failures);
checkGuardedCss(failures);
checkUx19Ratchet(failures);
checkUx22Ratchet(failures);
checkBrandRatchet(failures);
checkSearchComposition(failures);
checkCoreReadOnly(failures);
await checkPlugins(failures);
const elapsedMs = Math.round(performance.now() - t0);

if (failures.length > 0) {
  console.error(`check-invariants: FAIL (${failures.length} issue(s) in ${elapsedMs}ms)`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(`check-invariants: PASS (static preflight OK in ${elapsedMs}ms)`);
if (process.argv.includes('--with-tests')) {
  process.exit(runWithTests());
}
