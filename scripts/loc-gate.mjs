#!/usr/bin/env node
// loc-gate.mjs — LOC hard-cap gate (card C0.1, wave W00). ESM, Node >= 20.
// Walks mostiq-core src/test, desktop src/electron/e2e and scripts; counts
// exact lines via content.split('\n').length. Hard cap: 300 LOC per file.
// Flags:
//   --emit-baseline  print JSON baseline { generatedAt, hardCap, ... }
//   --strict-tsx     fail if a changed/new .tsx > 150 LOC (exemptions below)
//   --base=<ref>     git base for change detection (default HEAD, env LOC_GATE_BASE)
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const HARD_CAP = 300;
const TSX_CAP = 150;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);
const SCAN_ROOTS = [
  'packages/mostiq-core/src',
  'packages/mostiq-core/test',
  'apps/desktop/src',
  'apps/desktop/electron',
  'apps/desktop/e2e',
  'scripts',
];
const TSX_EXEMPT = new Set([
  'apps/desktop/src/components/AntiNoiseModal.tsx',
  'apps/desktop/src/components/PassportPanel.tsx',
]);

const toPosix = (p) => p.split(sep).join('/');

function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else if (ent.isFile()) out.push(full);
  }
}

function collect() {
  const abs = [];
  for (const r of SCAN_ROOTS) walk(join(ROOT, r), abs);
  abs.sort();
  const files = {};
  for (const f of abs) {
    files[toPosix(relative(ROOT, f))] = readFileSync(f, 'utf8').split('\n').length;
  }
  return files;
}

function git(args) {
  const res = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (res.error || res.status !== 0) return null;
  return res.stdout;
}

// Changed/new files vs base ref: committed+staged+unstaged diff plus untracked.
// Returns null when git is unavailable (strict mode then fails closed).
function changedFiles(base) {
  const diff = git(['diff', '--name-only', '--diff-filter=ACMR', base]);
  const untracked = git(['ls-files', '--others', '--exclude-standard']);
  if (diff === null && untracked === null) return null;
  const set = new Set();
  for (const out of [diff, untracked]) {
    if (!out) continue;
    for (const line of out.split('\n')) {
      const t = line.trim();
      if (t) set.add(toPosix(t));
    }
  }
  return set;
}

function strictTsxViolations(files, base) {
  const changed = changedFiles(base);
  if (changed === null) {
    console.error('loc-gate: WARNING git unavailable; --strict-tsx checks ALL .tsx (fail closed)');
  }
  const scope = changed ?? new Set(Object.keys(files));
  const checked = [];
  const violations = [];
  for (const [path, loc] of Object.entries(files)) {
    if (!path.endsWith('.tsx') || !scope.has(path)) continue;
    if (TSX_EXEMPT.has(path) || path.endsWith('.test.tsx')) continue;
    checked.push(path);
    if (loc > TSX_CAP) violations.push({ path, loc });
  }
  return { checked, violations, gitOk: changed !== null };
}

function printSummary(files, monoliths, tsxOver) {
  const total = Object.keys(files).length;
  console.log(`loc-gate: scanned ${total} files (hard cap ${HARD_CAP} LOC)`);
  console.log(`  monoliths > ${HARD_CAP}: ${monoliths.length}`);
  for (const m of monoliths) console.log(`    FAIL ${m.path} (${m.loc} LOC)`);
  console.log(`  tsx > ${TSX_CAP} (informational): ${tsxOver.length}`);
  for (const t of tsxOver) console.log(`    ${t.path} (${t.loc} LOC)`);
}

function main() {
  const argv = process.argv.slice(2);
  const emitBaseline = argv.includes('--emit-baseline');
  const strictTsx = argv.includes('--strict-tsx');
  const baseArg = argv.find((a) => a.startsWith('--base='));
  const base = baseArg ? baseArg.slice('--base='.length) : process.env.LOC_GATE_BASE || 'HEAD';

  const files = collect();
  const entries = Object.entries(files);
  const monoliths = entries
    .filter(([, loc]) => loc > HARD_CAP)
    .map(([path, loc]) => ({ path, loc }));
  const tsxOver = entries
    .filter(([p, loc]) => p.endsWith('.tsx') && loc > TSX_CAP)
    .map(([path, loc]) => ({ path, loc }));

  if (emitBaseline) {
    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      hardCap: HARD_CAP,
      monoliths_gt_300: monoliths,
      tsx_gt_150: tsxOver,
      files,
    }, null, 2));
  } else {
    printSummary(files, monoliths, tsxOver);
  }

  let exitCode = 0;
  if (strictTsx) {
    const { checked, violations, gitOk } = strictTsxViolations(files, base);
    const label = gitOk ? `base=${base}` : 'git unavailable, all .tsx';
    if (!emitBaseline) {
      const maxCheckedLoc = checked.reduce((acc, p) => Math.max(acc, files[p] || 0), 0);
      console.log(`  strict-tsx: ${checked.length} changed/new .tsx checked (${label}, maxLoc=${maxCheckedLoc}), violations: ${violations.length}`);
    }
    for (const v of violations) {
      console.error(`loc-gate: STRICT-TSX FAIL ${v.path} (${v.loc} > ${TSX_CAP} LOC)`);
    }
    if (violations.length > 0) exitCode = 1;
  }
  if (monoliths.length > 0) {
    console.error(`loc-gate: FAIL ${monoliths.length} file(s) exceed hard cap ${HARD_CAP} LOC`);
    exitCode = 1;
  } else if (!emitBaseline && exitCode === 0) {
    console.log('loc-gate: PASS(DEGRADED: NO_AST)');
  }
  process.exit(exitCode);
}

main();
