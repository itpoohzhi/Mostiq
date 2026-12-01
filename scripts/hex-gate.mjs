#!/usr/bin/env node
// hex-gate: люмс-гейт на прод-коде Mostiq (C0.2). Сканирует #hex/rgb(/rgba(/dangerouslySetInnerHTML/.innerHTML/z-index.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative, extname } from 'node:path';

const ROOT = process.cwd();
const SCAN_DIRS = [
  { root: 'apps/desktop/src', exts: ['css', 'ts', 'tsx', 'js', 'json'], excludeTest: true },
  { root: 'apps/desktop/electron', exts: ['mjs', 'cjs', 'js'] },
  { root: 'packages/mostiq-core/src', exts: ['js', 'mjs', 'json'] },
];
const HEX_RE = /#[0-9a-fA-F]{3,8}\b/;
const RGB_RE = /rgb\(|rgba\(/;
const DANGER_RE = /dangerouslySetInnerHTML/;
const INNER_HTML_RE = /\.innerHTML\s*=/;
const ZINDEX_RE = /z-index\s*:\s*([^;}]+)/g;
const ALLOWED_HEX = new Set(['apps/desktop/src/tokens.css']);
const isThemesCss = (r) => /^apps\/desktop\/src\/styles\/themes\/.*\.css$/.test(r);
const isToastMjs = (r) => r === 'apps/desktop/electron/toast.mjs';
const isWindowsMjs = (r) => r === 'apps/desktop/electron/windows.mjs';

function stripNoise(src) {
  return src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/(?![*\/])(?:\\.|[^/\n])*\//g, '');
}

async function gatherFiles() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    const base = join(ROOT, dir.root);
    try { await stat(base); } catch { continue; }
    const stack = [base];
    while (stack.length) {
      const cur = stack.pop();
      for (const e of await readdir(cur, { withFileTypes: true })) {
        const full = join(cur, e.name);
        if (e.isDirectory()) { if (!(dir.excludeTest && e.name === 'test')) stack.push(full); }
        else if (dir.exts.includes(extname(e.name).slice(1))) files.push(full);
      }
    }
  }
  return files;
}

function checkHexRgb(rel, src, v) {
  const lines = src.split('\n');
  const clean = stripNoise(src).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], cl = clean[i] || '';
    if (isWindowsMjs(rel)) {
      if (/backgroundColor\s*:/.test(line) && HEX_RE.test(line)) continue;
      if (HEX_RE.test(line) || RGB_RE.test(line)) v.push({ file: rel, line: i + 1, kind: 'hex-rgb', message: `Запрещённое вхождение в ${rel}:${i + 1}` });
      continue;
    }
    if (isToastMjs(rel)) {
      if (/--toast-/.test(line) && HEX_RE.test(line)) continue;
      if (HEX_RE.test(line) || RGB_RE.test(line)) v.push({ file: rel, line: i + 1, kind: 'hex-rgb', message: `Запрещённое вхождение в ${rel}:${i + 1}` });
      continue;
    }
    if (ALLOWED_HEX.has(rel) || isThemesCss(rel)) continue;
    if (HEX_RE.test(cl) || RGB_RE.test(cl)) v.push({ file: rel, line: i + 1, kind: 'hex-rgb', message: `Запрещённое вхождение в ${rel}:${i + 1}` });
  }
}

function checkDangerHtml(rel, src, v) {
  const lines = stripNoise(src).split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (DANGER_RE.test(lines[i])) v.push({ file: rel, line: i + 1, kind: 'dangerouslySetInnerHTML', message: `dangerouslySetInnerHTML в ${rel}:${i + 1}` });
    if (INNER_HTML_RE.test(lines[i])) v.push({ file: rel, line: i + 1, kind: 'innerHTML', message: `.innerHTML присваивание в ${rel}:${i + 1}` });
  }
}

function checkZIndex(rel, src, v) {
  if (!/\.css$/.test(rel)) return;
  const lines = stripNoise(src).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m; const re = new RegExp(ZINDEX_RE.source, 'g');
    while ((m = re.exec(line)) !== null) {
      const val = m[1].trim().replace(/[};].*$/, '').trim();
      if (val === '0' || val === '1' || val === 'auto' || /^var\(--z-/.test(val)) continue;
      v.push({ file: rel, line: i + 1, kind: 'z-index', message: `Произвольный z-index (${val}) в ${rel}:${i + 1}` });
    }
  }
}

async function run() {
  const violations = [];
  for (const full of await gatherFiles()) {
    const rel = relative(ROOT, full).replace(/\\/g, '/');
    let src;
    try { src = await readFile(full, 'utf8'); } catch { continue; }
    checkHexRgb(rel, src, violations);
    checkDangerHtml(rel, src, violations);
    checkZIndex(rel, src, violations);
  }
  const status = violations.length === 0 ? 'PASS' : 'FAIL';
  console.log(JSON.stringify({ status, violations }, null, 2));
  process.exit(violations.length === 0 ? 0 : 1);
}

run().catch((e) => { console.error(e); process.exit(2); });
