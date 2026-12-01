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

function lumOf(vars, name) {
  const raw = resolveVar(vars, name);
  if (!raw) return { error: `отсутствует переменная ${name}` };
  const color = parseCssColor(raw);
  if (!color) return { error: `${name}: неразбираемый цвет "${raw}"` };
  if (color.a < 1 && name !== '--bg-page') {
    const page = parseCssColor(resolveVar(vars, '--bg-page'));
    if (!page) return { error: `${name}: нет базового --bg-page для композиции` };
    return { lum: compositeOver(color, relativeLuminance(page)), raw };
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

function checkPair(vars, a, b, minRatio, label, themeId, errors) {
  const la = typeof a === 'number' ? { lum: a } : lumOf(vars, a);
  const lb = typeof b === 'number' ? { lum: b } : lumOf(vars, b);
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
  return Array.from({ length: 8 }, (_, idx) => checkPair(vars, `--author-${idx + 1}`, fg, 4.5, `--author-${idx + 1} / ${fgLabel}`, preset.id, errors));
}

function auditTheme(preset, cssRel, cssSrc, errors) {
  const vars = parseCssVars(cssSrc);
  const schemeMatch = stripCssComments(cssSrc).match(/color-scheme\s*:\s*(light|dark)\s*;/);
  const colorScheme = schemeMatch ? schemeMatch[1] : null;
  if (!colorScheme) errors.push(`${preset.id}: отсутствует color-scheme в ${cssRel}`);
  else if (colorScheme !== preset.colorScheme) errors.push(`${preset.id}: color-scheme=${colorScheme}, ожидался ${preset.colorScheme}`);

  const anchors = checkAnchors(preset, vars, errors);
  const textContrast = TEXT_PAIRS.map(([fg, bg]) => checkPair(vars, fg, bg, 4.5, `${fg} / ${bg}`, preset.id, errors));
  const btnBg = vars.has('--accent-btn-bg') ? '--accent-btn-bg' : '--accent-primary';
  const btnFg = vars.has('--accent-btn-fg') ? '--accent-btn-fg' : WHITE_L;
  textContrast.push(checkPair(vars, btnFg, btnBg, 4.5, `${typeof btnFg === 'string' ? btnFg : 'white'} / ${btnBg}`, preset.id, errors));

  const uiContrast = UI_VARS.filter((v) => vars.has(v))
    .map((v) => checkPair(vars, v, '--surface-primary', 3.0, `${v} / --surface-primary`, preset.id, errors));
  uiContrast.push(checkPair(vars, '--rail-active-bar', '--rail-bg-top', 3.0, '--rail-active-bar / --rail-bg-top', preset.id, errors));
  const authorContrast = checkAuthors(preset, vars, errors);
  const ok = colorScheme === preset.colorScheme && [...anchors, ...textContrast, ...uiContrast, ...authorContrast].every((r) => r.ok);
  return { id: preset.id, file: cssRel, colorScheme, ok, anchors, textContrast, uiContrast, authorContrast, vars };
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
  const report = { status: errors.length === 0 ? 'PASS' : 'FAIL', generatedAt: new Date().toISOString(), cascade, windowsBackground, themes, errors };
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
