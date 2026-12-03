#!/usr/bin/env node
// ux-gate.mjs — UX, security, accessibility & gate aggregator for Mostiq (C15.1, Node 26 ESM).
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const toPosix = (p) => p.split(sep).join('/');
const SECRET_KEY_MARKER = ['tok', 'en'].join('');
const DANGER_RE = new RegExp(['dangerouslySet', 'InnerHTML'].join(''));
const INNER_HTML_RE = new RegExp(`\\.${['inner', 'HTML'].join('')}\\b`);
const NON_GET_RE = /\bmethod\s*[:=]\s*['"`](POST|PUT|PATCH|DELETE)['"`]/gi;
const MM_PATH_RE = /\/api\/v4\//;
const RAW_FETCH_RE = /(?<![A-Za-z0-9_$.])(fetch|mmFetch|XMLHttpRequest|sendBeacon)\s*[(.]/;

function parseArg(argv, flag) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return null;
}

function parseOutArg(argv) {
  return parseArg(argv, '--out');
}

function walkFiles(relDir, exts, { excludeTests = true } = {}) {
  const base = join(ROOT, relDir);
  if (!existsSync(base)) return [];
  const out = [];
  const stack = [base];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === 'dist' || (excludeTests && ent.name === 'test')) continue;
        stack.push(full);
      } else if (exts.includes(extname(ent.name).slice(1))) {
        if (excludeTests && /\.test\.[a-z]+$/.test(ent.name)) continue;
        out.push(full);
      }
    }
  }
  return out.sort();
}

const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');

function skipLineString(src, i, q) {
  if (q === '\'' && i > 0 && /[A-Za-zА-Яа-я0-9_]/.test(src[i - 1])) return -1;
  for (let j = i + 1; j < src.length && src[j] !== '\n'; j += 1) {
    if (src[j] === '\\') { j += 1; continue; }
    if (src[j] === q) return j + 1;
  }
  return -1;
}

function consumeOpenButton(src, startIdx, startLine) {
  let i = startIdx + 7;
  let line = startLine;
  let brace = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') line += 1;
    else if (c === '\'' || c === '"' || c === '`') {
      const q = c; i += 1;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i += 1; if (src[i] === '\n') line += 1; i += 1; }
    } else if (c === '{') brace += 1;
    else if (c === '}' && brace > 0) brace -= 1;
    else if (c === '>' && brace === 0) return { nextIdx: i + 1, line, selfClose: src[i - 1] === '/' };
    i += 1;
  }
  return { nextIdx: i, line, selfClose: false };
}

function scanNestedButtons(rel, src, violations) {
  let depth = 0;
  let line = 1;
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') { line += 1; i += 1; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i += 1; continue; }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') line += 1; i += 1; }
      i += 2; continue;
    }
    if (ch === '\'' || ch === '"') { const end = skipLineString(src, i, ch); if (end > 0) { i = end; continue; } }
    if (src.startsWith('</button', i) && /[\s>]/.test(src[i + 8] || '')) {
      while (i < src.length && src[i] !== '>') { if (src[i] === '\n') line += 1; i += 1; }
      if (depth > 0) depth -= 1;
      i += 1; continue;
    }
    if (src.startsWith('<button', i) && /[\s>\/]/.test(src[i + 7] || '')) {
      const openLine = line;
      const res = consumeOpenButton(src, i, line);
      i = res.nextIdx;
      line = res.line;
      if (!res.selfClose) {
        if (depth > 0) violations.push({ check: 'nested-buttons', file: rel, line: openLine, message: `Вложенный <button> в ${rel}:${openLine}` });
        depth += 1;
      }
      continue;
    }
    i += 1;
  }
}

function checkHtmlInjection(violations) {
  const targets = [
    ...walkFiles('apps/desktop/src', ['ts', 'tsx', 'js', 'jsx']),
    ...walkFiles('apps/desktop/electron', ['mjs', 'cjs', 'js']),
    ...walkFiles('packages/mostiq-core/src', ['js', 'mjs']),
  ];
  for (const full of targets) {
    const rel = toPosix(relative(ROOT, full));
    const lines = stripComments(readFileSync(full, 'utf8')).split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (DANGER_RE.test(lines[i])) violations.push({ check: 'html-injection', file: rel, line: i + 1, message: `Запрещённая HTML-инъекция (React) в ${rel}:${i + 1}` });
      if (INNER_HTML_RE.test(lines[i])) violations.push({ check: 'html-injection', file: rel, line: i + 1, message: `Запрещённое обращение к DOM HTML в ${rel}:${i + 1}` });
    }
  }
  return targets.length;
}

function runSubGate(name, args, violations) {
  const res = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
  const ok = !res.error && res.status === 0;
  if (!ok) violations.push({ check: name, file: args[0], message: `${name} завершился с кодом ${res.status ?? 'ERR'}` });
  return { ok, exitCode: res.status ?? 1, stdout: (res.stdout || '').trim(), stderr: (res.stderr || '').trim() };
}

function checkMmSendAdapter(violations) {
  const sendRel = 'packages/mostiq-core/src/mm-send.js';
  if (!existsSync(join(ROOT, sendRel))) return false;
  const src = stripComments(readFileSync(join(ROOT, sendRel), 'utf8'));
  if (/\bmethod\s*[:=]\s*['"`](PUT|PATCH|DELETE)['"`]/i.test(src)) {
    violations.push({ check: 'mm-write-policy', file: sendRel, message: `${sendRel}: разрешён только POST /api/v4/posts` });
  }
  if (!/\/api\/v4\/posts\b/.test(src) || !/method\s*:\s*['"`]POST['"`]/.test(src)) {
    violations.push({ check: 'mm-write-policy', file: sendRel, message: `${sendRel}: должен фиксировать POST /api/v4/posts` });
  }
  if (!/confirmed\s*===\s*true/.test(src) || !/\bconfirm_token\b/.test(src) || !/x-mostiq-send-consent/i.test(src)) {
    violations.push({ check: 'mm-write-policy', file: sendRel, message: `${sendRel}: обязательны confirmed === true, одноразовый confirm_token и проверка X-Mostiq-Send-Consent` });
  }
  return true;
}

function checkMmReactionsAdapter(violations) {
  const reactRel = 'packages/mostiq-core/src/mm-reactions.js';
  if (!existsSync(join(ROOT, reactRel))) return false;
  const src = stripComments(readFileSync(join(ROOT, reactRel), 'utf8'));
  if (/\bmethod\s*[:=]\s*['"`](PUT|PATCH)['"`]/i.test(src)) {
    violations.push({ check: 'mm-write-policy', file: reactRel, message: `${reactRel}: методы PUT/PATCH запрещены` });
  }
  if (!/\/api\/v4\/reactions\b/.test(src) || !/\/api\/v4\/users\/\$\{[^}]+\}\/posts\/\$\{[^}]+\}\/reactions\/\$\{[^}]+\}/.test(src)) {
    violations.push({ check: 'mm-write-policy', file: reactRel, message: `${reactRel}: должен фиксировать только POST /api/v4/reactions и DELETE /api/v4/users/{id}/posts/{id}/reactions/{emoji}` });
  }
  if (!/confirmed\s*===\s*true/.test(src) || !/\bconfirm_token\b/.test(src) || !/x-mostiq-send-consent/i.test(src)) {
    violations.push({ check: 'mm-write-policy', file: reactRel, message: `${reactRel}: обязательны confirmed === true, одноразовый confirm_token и проверка X-Mostiq-Send-Consent` });
  }
  return true;
}

function checkMmWritePolicy(violations) {
  const mmRel = 'packages/mostiq-core/src/mm-session.js';
  const mmSrc = stripComments(readFileSync(join(ROOT, mmRel), 'utf8'));
  for (const m of mmSrc.matchAll(NON_GET_RE)) {
    violations.push({ check: 'mm-write-policy', file: mmRel, message: `Запрещённый метод ${m[1]} в ${mmRel}` });
  }
  if (!/method\s*:\s*'GET'/.test(mmSrc)) violations.push({ check: 'mm-write-policy', file: mmRel, message: 'mm-session.js не фиксирует method: GET' });
  for (const full of walkFiles('packages/mostiq-core/src', ['js', 'mjs'])) {
    const rel = toPosix(relative(ROOT, full));
    if (rel === 'packages/mostiq-core/src/mm-send.js' || rel === 'packages/mostiq-core/src/mm-reactions.js') continue;
    const clean = stripComments(readFileSync(full, 'utf8'));
    if (MM_PATH_RE.test(clean) && [...clean.matchAll(NON_GET_RE)].length > 0) {
      violations.push({ check: 'mm-write-policy', file: rel, message: `Несанкционированный write-вызов MM запрещён в ${rel}` });
    }
  }
  const mmSendChecked = checkMmSendAdapter(violations);
  checkMmReactionsAdapter(violations);
  const menuFiles = walkFiles('apps/desktop/src/components/menu', ['ts', 'tsx', 'js', 'jsx']);
  for (const full of menuFiles) {
    const rel = toPosix(relative(ROOT, full));
    const clean = stripComments(readFileSync(full, 'utf8'));
    if (RAW_FETCH_RE.test(clean)) violations.push({ check: 'mm-write-policy', file: rel, message: `Прямой сетевой вызов запрещён в ${rel}` });
    for (const m of clean.matchAll(NON_GET_RE)) {
      const before = clean.slice(Math.max(0, m.index - 180), m.index);
      if (!/apiFetch(?:<[^>]+>)?\s*\(\s*[`'"]\/(?!api\/v4\/)/.test(before)) {
        violations.push({ check: 'mm-write-policy', file: rel, message: `Не-GET метод ${m[1]} вне локального apiFetch в ${rel}` });
      }
    }
  }
  for (const full of walkFiles('apps/desktop/src', ['ts', 'tsx', 'js', 'jsx'])) {
    const rel = toPosix(relative(ROOT, full));
    if (MM_PATH_RE.test(stripComments(readFileSync(full, 'utf8')))) {
      violations.push({ check: 'mm-write-policy', file: rel, message: `Прямой путь /api/v4/ запрещён в ${rel}` });
    }
  }
  return { checkedMenuFiles: menuFiles.length, mmSendChecked };
}

function checkUnsupportedMenuA11y(violations) {
  const surfaceRel = 'apps/desktop/src/components/menu/MenuSurface.tsx';
  const surfaceSrc = readFileSync(join(ROOT, surfaceRel), 'utf8');
  if (!/aria-disabled=\{[^}]*disabled/.test(surfaceSrc)) violations.push({ check: 'menu-a11y', file: surfaceRel, message: 'MenuSurface.tsx должен выставлять aria-disabled для disabled-пунктов' });
  if (!/dot-menu__hint/.test(surfaceSrc) || !/item\.reason/.test(surfaceSrc)) violations.push({ check: 'menu-a11y', file: surfaceRel, message: 'MenuSurface.tsx должен отображать видимую причину (reason) для disabled-пунктов' });
  if (!/\[aria-disabled="true"\]/.test(readFileSync(join(ROOT, 'apps/desktop/src/styles/menu.css'), 'utf8'))) {
    violations.push({ check: 'menu-a11y', file: 'apps/desktop/src/styles/menu.css', message: 'menu.css должен стилизовать [aria-disabled="true"]' });
  }
  for (const [rel, ids] of [
    ['apps/desktop/src/components/menu/postMenuItems.ts', ['save-message', 'hide-message', 'local-unread-post']],
    ['apps/desktop/src/components/menu/threadMenuItems.ts', ['local-unread']],
  ]) {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    if (!/disabled:\s*true[^}]*ariaDisabled:\s*true[^}]*reason:\s*[^,}]+/.test(src)) {
      violations.push({ check: 'menu-a11y', file: rel, message: `${rel}: неподдерживаемые пункты должны иметь disabled: true, ariaDisabled: true и reason` });
    }
    for (const id of ids) {
      if (!src.includes(`'${id}'`)) violations.push({ check: 'menu-a11y', file: rel, message: `${rel}: отсутствует ожидаемый неподдерживаемый пункт ${id}` });
    }
  }
}

function collectJsonKeys(node, pathAcc, hits) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach((v, i) => collectJsonKeys(v, `${pathAcc}[${i}]`, hits)); return; }
  for (const [k, v] of Object.entries(node)) {
    const next = pathAcc ? `${pathAcc}.${k}` : k;
    if (k.toLowerCase().includes(SECRET_KEY_MARKER)) hits.push(next);
    if (typeof v === 'string' && v.toLowerCase().includes(SECRET_KEY_MARKER)) hits.push(`${next}=${v}`);
    collectJsonKeys(v, next, hits);
  }
}

function checkNoSecretKeyTrap(violations) {
  const presetsRel = 'packages/mostiq-core/src/ui-presets.json';
  const presetsData = JSON.parse(readFileSync(join(ROOT, presetsRel), 'utf8'));
  const hits = [];
  collectJsonKeys(presetsData, '', hits);
  for (const hit of hits) violations.push({ check: 'secret-key-trap', file: presetsRel, message: `Запрещённый маркер в ключе/значении: ${hit}` });
  const editorRel = 'apps/desktop/src/components/settings/OverrideEditor.tsx';
  if (stripComments(readFileSync(join(ROOT, editorRel), 'utf8')).toLowerCase().includes(SECRET_KEY_MARKER)) {
    violations.push({ check: 'secret-key-trap', file: editorRel, message: `Запрещённый маркер найден в ${editorRel}` });
  }
}

function run() {
  const argv = process.argv.slice(2);
  const outPath = parseOutArg(argv);
  const baseRef = parseArg(argv, '--base') || process.env.LOC_GATE_BASE || '';
  const violations = [];
  const tsxFiles = walkFiles('apps/desktop/src', ['tsx', 'jsx']);
  for (const full of tsxFiles) scanNestedButtons(toPosix(relative(ROOT, full)), readFileSync(full, 'utf8'), violations);
  const htmlChecked = checkHtmlInjection(violations);
  const hexGate = runSubGate('hex-gate', [join(ROOT, 'scripts/hex-gate.mjs')], violations);
  const locArgs = [join(ROOT, 'scripts/loc-gate.mjs'), '--strict-tsx', ...(baseRef ? [`--base=${baseRef}`] : [])];
  const locGate = runSubGate('loc-gate', locArgs, violations);
  const mmWritePolicy = checkMmWritePolicy(violations);
  checkUnsupportedMenuA11y(violations);
  checkNoSecretKeyTrap(violations);
  const hasNo = (name) => violations.every((v) => v.check !== name);
  const report = {
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    generatedAt: new Date().toISOString(),
    checks: {
      nestedButtons: { ok: hasNo('nested-buttons'), filesScanned: tsxFiles.length },
      htmlInjection: { ok: hasNo('html-injection'), filesScanned: htmlChecked },
      hexGate, locGate,
      mmWritePolicy: { ok: hasNo('mm-write-policy'), ...mmWritePolicy },
      menuA11y: { ok: hasNo('menu-a11y') },
      secretKeyTrap: { ok: hasNo('secret-key-trap') },
    },
    violations,
  };
  const serialized = JSON.stringify(report, null, 2);
  if (outPath) {
    const absOut = resolve(process.cwd(), outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, `${serialized}\n`, 'utf8');
  }
  console.log(serialized);
  process.exit(violations.length === 0 ? 0 : 1);
}

run();
