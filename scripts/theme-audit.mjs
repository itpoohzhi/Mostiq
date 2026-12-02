#!/usr/bin/env node
// theme-audit.mjs — WCAG 2.x, cascade & parity gate for Mostiq themes (C15.1, Node 26 ESM).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCssColor, relativeLuminance, contrastRatio, compositeOver } from '../packages/mostiq-core/src/contrast.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THEME_FILES = {
  'mattermost-denim': 'denim.css',
  'mattermost-quartz': 'quartz.css',
  'mattermost-onyx': 'onyx.css',
  'sber-corporate': 'sber.css',
  'telegram-classic': 'telegram.css',
};
const ANCHOR_MAP = [
  ['pageL', '--bg-page', 0.01], ['textPrimaryL', '--text-primary', 0.01],
  ['railBgL', '--rail-bg-top', 0.01], ['railTextL', '--rail-text', 0.01],
  ['topbarBgL', '--topbar-bg', 0.01], ['topbarFgL', '--topbar-fg', 0.01],
  ['surfaceOtherL', '--bubble-bg-other', 0.02], ['surfaceSelfL', '--bubble-bg-self', 0.02],
];
const TEXT_PAIRS = [
  ['--text-primary', '--surface-primary'], ['--text-secondary', '--surface-primary'],
  ['--text-muted', '--surface-secondary'], ['--topbar-fg', '--topbar-bg'],
  ['--rail-text', '--rail-bg-top'], ['--text-primary', '--bubble-bg-self'],
  ['--text-primary', '--bubble-bg-other'],
  // AD-001/AD-006: muted-текст rail и текст поверх полупрозрачных hover/active слоёв.
  ['--rail-text-muted', '--rail-bg-top'], ['--rail-text', '--rail-hover'], ['--rail-text', '--rail-active'],
];
const UI_VARS = ['--accent-btn-bg', '--accent-primary', '--border-strong', '--border-focus'];
const WHITE_L = 1;

function parseArgs(argv) {
  let json = false;
  let outPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--json') json = true;
    else if (argv[i] === '--out' && argv[i + 1]) { outPath = argv[i + 1]; i += 1; }
    else if (argv[i].startsWith('--out=')) outPath = argv[i].slice('--out='.length);
  }
  return { json, outPath };
}

const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function parseCssVars(css) {
  const vars = new Map();
  for (const m of stripCssComments(css).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) {
    if (!vars.has(m[1])) vars.set(m[1], m[2].trim());
  }
  return vars;
}

function resolveVar(vars, name, depth = 0) {
  if (depth > 4) return null;
  const val = vars.get(name);
  if (!val) return null;
  const ref = val.match(/^var\((--[a-z0-9-]+)\)$/);
  return ref ? resolveVar(vars, ref[1], depth + 1) : val;
}

function lumOf(vars, name, baseVar = '--bg-page') {
  const raw = resolveVar(vars, name);
  if (!raw) return { error: `отсутствует переменная ${name}` };
  const color = parseCssColor(raw);
  if (!color) return { error: `${name}: неразбираемый цвет "${raw}"` };
  if (color.a < 1 && name !== baseVar) {
    const base = lumOf(vars, baseVar, baseVar);
    if (base.lum === undefined) return { error: `${name}: нет базового ${baseVar} для композиции` };
    return { lum: compositeOver(color, base.lum), raw };
  }
  return { lum: relativeLuminance(color), raw };
}

function checkCascade(mainSrc, expectedThemes) {
  const imports = Array.from(mainSrc.matchAll(/import\s+['"]([^'"]+\.css)['"]\s*;/g), (m) => m[1]);
  const errors = [];
  const req = ['./tokens.css', './styles/menu.css', './styles/bubbles.css', './styles.css'];
  const [tIdx, mIdx, bIdx, sIdx] = req.map((r) => {
    const p = imports.indexOf(r);
    if (p < 0) errors.push(`main.tsx: отсутствует импорт ${r}`);
    return p;
  });
  const themeIdxs = expectedThemes.map((f) => {
    const p = imports.indexOf(`./styles/themes/${f}`);
    if (p < 0) errors.push(`main.tsx: отсутствует импорт ./styles/themes/${f}`);
    return p;
  }).filter((p) => p >= 0);
  if (tIdx >= 0 && themeIdxs.some((p) => p < tIdx)) errors.push('main.tsx: themes/*.css должны идти после tokens.css');
  if (mIdx >= 0 && themeIdxs.some((p) => p > mIdx)) errors.push('main.tsx: themes/*.css должны идти до menu.css');
  if (mIdx >= 0 && bIdx >= 0 && mIdx > bIdx) errors.push('main.tsx: menu.css должен идти до bubbles.css');
  if (bIdx >= 0 && sIdx >= 0 && bIdx > sIdx) errors.push('main.tsx: bubbles.css должен идти до styles.css');
  return { ok: errors.length === 0, imports, errors };
}

function checkWindowsBg(windowsSrc, denimVars) {
  const lines = windowsSrc.split('\n');
  const re = new RegExp(`${['background', 'Color'].join('')}\\s*:\\s*['"]([^'"]+)['"]`);
  let found = null;
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(re);
    if (m) { found = { line: i + 1, color: m[1] }; break; }
  }
  const denimBg = resolveVar(denimVars, '--bg-page');
  const errors = [];
  if (!found) errors.push('windows.mjs: не найден backgroundColor');
  else if (!parseCssColor(found.color)) errors.push(`windows.mjs:${found.line}: невалидный цвет ${found.color}`);
  else if (found.color !== denimBg) errors.push(`windows.mjs:${found.line} (${found.color}) !== denim.css --bg-page (${denimBg})`);
  return { ok: errors.length === 0, line: found?.line ?? null, windowsColor: found?.color ?? null, denimBgPage: denimBg, errors };
}

// <= 5 параметров: контекст { vars, minRatio, themeId, errors } + пара fg/bg с фоном композиции.
function checkPair(ctx, a, b, label, bgBase = '--bg-page') {
  const { vars, minRatio, themeId, errors } = ctx;
  const la = typeof a === 'number' ? { lum: a } : lumOf(vars, a, bgBase);
  const lb = typeof b === 'number' ? { lum: b } : lumOf(vars, b, bgBase);
  if (la.error || lb.error) {
    errors.push(`${themeId} ${label}: ${la.error || lb.error}`);
    return { pair: label, ratio: null, minRatio, ok: false };
  }
  const ratio = Number(contrastRatio(la.lum, lb.lum).toFixed(2));
  const ok = ratio >= minRatio;
  if (!ok) errors.push(`${themeId} ${label}: контраст ${ratio} < ${minRatio}`);
  return { pair: label, ratio, minRatio, ok };
}

function checkAnchors(preset, vars, errors) {
  return ANCHOR_MAP.map(([key, cssVar, tol]) => {
    const expected = preset.contrastAnchors?.[key];
    const res = lumOf(vars, cssVar);
    const actual = res.lum !== undefined ? Number(res.lum.toFixed(4)) : null;
    const delta = actual !== null && typeof expected === 'number' ? Number(Math.abs(actual - expected).toFixed(4)) : null;
    const ok = delta !== null && delta < tol;
    if (!ok) errors.push(`${preset.id} anchor ${key} (${cssVar}): L_css=${actual}, L_json=${expected}, tol=${tol}`);
    return { key, cssVar, actual, expected, delta, tol, ok };
  });
}

function checkAuthors(preset, vars, errors) {
  const fgVar = vars.has('--author-fg') ? '--author-fg' : null;
  if (preset.colorScheme === 'light' && fgVar && lumOf(vars, fgVar).lum !== WHITE_L) {
    errors.push(`${preset.id}: --author-fg в светлой теме должен быть белым`);
  }
  const fg = preset.colorScheme === 'light' ? WHITE_L : (fgVar ?? WHITE_L);
  const fgLabel = preset.colorScheme === 'light' ? 'white' : (fgVar ?? 'white');
  const ctx = { vars, minRatio: 4.5, themeId: preset.id, errors };
  return Array.from({ length: 8 }, (_, idx) => checkPair(ctx, `--author-${idx + 1}`, fg, `--author-${idx + 1} / ${fgLabel}`));
}

// Полупрозрачные rail-слои (--rail-hover/--rail-active) компонуются поверх rail, а не --bg-page.
const RAIL_BG_VARS = new Set(['--rail-hover', '--rail-active']);

function auditTheme(preset, cssRel, cssSrc, errors) {
  const vars = parseCssVars(cssSrc);
  const schemeMatch = stripCssComments(cssSrc).match(/color-scheme\s*:\s*(light|dark)\s*;/);
  const colorScheme = schemeMatch ? schemeMatch[1] : null;
  if (!colorScheme) errors.push(`${preset.id}: отсутствует color-scheme в ${cssRel}`);
  else if (colorScheme !== preset.colorScheme) errors.push(`${preset.id}: color-scheme=${colorScheme}, ожидался ${preset.colorScheme}`);

  const anchors = checkAnchors(preset, vars, errors);
  const aa = { vars, minRatio: 4.5, themeId: preset.id, errors };
  const textContrast = TEXT_PAIRS.map(([fg, bg]) => checkPair(aa, fg, bg, `${fg} / ${bg}`, RAIL_BG_VARS.has(bg) ? '--rail-bg-top' : '--bg-page'));
  const btnBg = vars.has('--accent-btn-bg') ? '--accent-btn-bg' : '--accent-primary';
  const btnHover = vars.has('--accent-btn-hover') ? '--accent-btn-hover' : '--accent-hover';
  const btnFg = vars.has('--accent-btn-fg') ? '--accent-btn-fg' : (vars.has('--text-inverse') ? '--text-inverse' : WHITE_L);
  const fgLabel = typeof btnFg === 'string' ? btnFg : 'white';
  textContrast.push(checkPair(aa, btnFg, btnBg, `${fgLabel} / ${btnBg}`));
  // AD-006: текст выбранной кнопки обязан оставаться читаемым и на hover-фоне акцента.
  textContrast.push(checkPair(aa, btnFg, btnHover, `${fgLabel} / ${btnHover}`));
  textContrast.push(checkPair(aa, '--accent-text', '--surface-active', '--accent-text / --surface-active'));

  const uiContrast = UI_VARS.filter((v) => vars.has(v))
    .map((v) => checkPair({ ...aa, minRatio: 3.0 }, v, '--surface-primary', `${v} / --surface-primary`));
  uiContrast.push(checkPair({ ...aa, minRatio: 3.0 }, '--rail-active-bar', '--rail-bg-top', '--rail-active-bar / --rail-bg-top'));
  const authorContrast = checkAuthors(preset, vars, errors);
  const ok = colorScheme === preset.colorScheme && [...anchors, ...textContrast, ...uiContrast, ...authorContrast].every((r) => r.ok);
  return { id: preset.id, file: cssRel, colorScheme, ok, anchors, textContrast, uiContrast, authorContrast, vars };
}

// AD-006: статический детектор :hover-перебития выбранных кнопок (только background-перебития;
// color от generic button:hover не меняется, поэтому ложных падений нет).
const HOVER_GUARDS = [
  { file: 'controls.css', base: '.style-knob__option', states: ['.is-selected', '[aria-pressed="true"]'] },
  { file: 'controls.css', base: '.style-knob__toggle', states: ['.is-selected'] },
  { file: 'controls.css', base: '.theme-quick-toggle__btn', states: ['.is-active', '[aria-pressed="true"]'] },
  { file: 'side-panel.css', base: '.thread-list .channel-category-toggle', states: [''] },
];

function parseCssRules(css) {
  const clean = stripCssComments(css);
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const selectors = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const bg = m[2].match(/(?:^|;)\s*(?:background|background-color)\s*:\s*([^;]+)/);
    rules.push({ selectors, background: bg ? bg[1].trim() : null });
  }
  return rules;
}

function specOf(sel) {
  let s = sel.replace(/::[a-z-]+/g, '');
  const ids = (s.match(/#[\w-]+/g) || []).length;
  s = s.replace(/#[\w-]+/g, '');
  const attrs = (s.match(/\[[^\]]*\]/g) || []).length;
  s = s.replace(/\[[^\]]*\]/g, '');
  const classes = (s.match(/\.[\w-]+/g) || []).length;
  s = s.replace(/\.[\w-]+/g, '');
  const pseudo = (s.match(/:[a-z-]+(?:\([^)]*\))?/g) || []).length;
  s = s.replace(/:[a-z-]+(?:\([^)]*\))?/g, '');
  const types = (s.match(/(?:^|[\s>+~(])[a-zA-Z][\w-]*/g) || []).length;
  return ids * 10000 + (classes + attrs + pseudo) * 100 + types;
}

// Убираем :hover И :not(...) ДО разбиения: `.is-selected:hover:not(:disabled)` содержит
// ':not(', который иначе ломает compound-разбиение и даёт ложное несовпадение.
const stripHoverParts = (sel) => sel.replace(/:not\([^)]*\)/g, '').replace(/:hover(?![\w-])/g, '').replace(/\s+/g, ' ').trim();

// true, если hover-селектор применяется к тому же выбранному элементу, что и sel (без :hover-цепочек).
function coversSelected(sel, hov) {
  if (!hov.includes(':hover')) return false;
  const h = stripHoverParts(hov);
  if (!h) return false;
  return h.split(/[\s>+~]+/).every((compound) => compound.split(/(?=[.:#[])/).filter(Boolean).every((t) => sel.includes(t)));
}

// AD-006: явный выбранный :hover-guard с семантическим active/hover-токеном — не перебитие,
// даже если фон отличается от базового выбранного состояния (accent-btn-hover, surface-active и т.п.).
const SAFE_HOVER_BG = /var\(--(?:accent-btn-hover|surface-active|topbar-toggle-active-bg|rail-hover)\b/;

function checkHoverOverrides(cssByFile) {
  const errors = [];
  const rulesByFile = new Map(Object.entries(cssByFile).map(([f, src]) => [f, parseCssRules(src)]));
  for (const guard of HOVER_GUARDS) {
    const own = rulesByFile.get(guard.file) || [];
    const all = [...rulesByFile.values()].flat();
    for (const state of guard.states) {
      const sel = guard.base + state;
      const baseBg = own.find((r) => r.background && r.selectors.some((s) => s === sel))?.background ?? null;
      if (!baseBg) { errors.push(`${guard.file}: нет background у ${sel}`); continue; }
      const guarded = own.some((r) => r.background && r.selectors.some((s) => coversSelected(sel, s) && specOf(s) >= specOf(`${guard.base}:hover:not(:disabled)`)));
      // Победитель каскада среди hover-правил, покрывающих выбранный элемент: max (spec, порядок в CSS).
      const winner = all.flatMap((r, idx) => (r.background ? r.selectors.map((s) => ({ s, bg: r.background, idx })) : []))
        .filter((h) => coversSelected(sel, h.s) && specOf(h.s) >= specOf(sel))
        .reduce((best, h) => (!best || specOf(h.s) > specOf(best.s) || (specOf(h.s) === specOf(best.s) && h.idx >= best.idx) ? h : best), null);
      const beaten = winner !== null && winner.bg !== baseBg && !SAFE_HOVER_BG.test(winner.bg);
      if (!guarded || beaten) errors.push(`${guard.file}: hover перебивает выбранный ${sel}${beaten ? ` (${winner.s})` : ' (нет hover-guard >= (0,3,0))'}`);
    }
  }
  return { ok: errors.length === 0, errors, guards: HOVER_GUARDS.map((g) => `${g.file}:${g.base}`) };
}

function run() {
  const { json, outPath } = parseArgs(process.argv.slice(2));
  const errors = [];
  const presetsJson = JSON.parse(readFileSync(join(ROOT, 'packages/mostiq-core/src/ui-presets.json'), 'utf8'));
  const tokensSrc = readFileSync(join(ROOT, 'apps/desktop/src/tokens.css'), 'utf8');
  if (!/color-scheme\s*:\s*light\s*;/.test(stripCssComments(tokensSrc))) errors.push('tokens.css: отсутствует color-scheme');
  const cascade = checkCascade(readFileSync(join(ROOT, 'apps/desktop/src/main.tsx'), 'utf8'), Object.values(THEME_FILES));
  errors.push(...cascade.errors);

  let denimVars = new Map();
  const themes = presetsJson.presets.map((preset) => {
    const fileName = THEME_FILES[preset.id];
    if (!fileName) { errors.push(`нет CSS-файла для ${preset.id}`); return { id: preset.id, ok: false }; }
    const cssRel = `apps/desktop/src/styles/themes/${fileName}`;
    const res = auditTheme(preset, cssRel, readFileSync(join(ROOT, cssRel), 'utf8'), errors);
    if (preset.id === 'mattermost-denim') denimVars = res.vars;
    const { vars: _vars, ...publicTheme } = res;
    return publicTheme;
  });

  const windowsBackground = checkWindowsBg(readFileSync(join(ROOT, 'apps/desktop/electron/windows.mjs'), 'utf8'), denimVars);
  errors.push(...windowsBackground.errors);
  const hoverOverrides = checkHoverOverrides(Object.fromEntries(['controls.css', 'side-panel.css'].map((f) => [f, readFileSync(join(ROOT, 'apps/desktop/src', f), 'utf8')])));
  errors.push(...hoverOverrides.errors);
  const report = { status: errors.length === 0 ? 'PASS' : 'FAIL', generatedAt: new Date().toISOString(), cascade, windowsBackground, hoverOverrides, themes, errors };
  const serialized = JSON.stringify(report, null, 2);
  if (outPath) {
    const absOut = resolve(process.cwd(), outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, `${serialized}\n`, 'utf8');
  }
  if (json || outPath) console.log(serialized);
  else console.log(`theme-audit: ${report.status} (${themes.length} themes, ${errors.length} errors)`);
  process.exit(errors.length === 0 ? 0 : 1);
}

run();
