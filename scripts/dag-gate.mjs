#!/usr/bin/env node
// dag-gate.mjs — статический архитектурный гейт Mostiq (W22, Node >= 20 ESM).
// (1) DAG в packages/mostiq-core/src, (2) запрет node:sqlite и доменных модулей в UI/Electron,
// (3) запрет node:sqlite/setPriority в indexer-worker.js, (4) single-writer ownership таблиц.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CORE_DIR = 'packages/mostiq-core/src';
const WORKER_REL = `${CORE_DIR}/indexer-worker.js`;
const toPosix = (p) => p.split(sep).join('/');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');
const UI_ALLOWED = new Set(['packages/mostiq-core/src/ui-presets.json']);
const ELECTRON_ALLOWED = new Map([['apps/desktop/electron/security.mjs', new Set(['packages/mostiq-core/src/egress-policy.js'])]]);

const TABLE_OWNERS = Object.freeze({
  post_mentions: { owner: 'reply-state-projector.js' }, thread_reply_state: { owner: 'reply-state-projector.js' },
  reply_state_audit: { owner: 'reply-state-projector.js' }, thread_passports_req01_backup: { owner: 'migrations-batch2.js' },
  index_channel_cursor: { owner: 'indexer.js' }, index_runs: { owner: 'indexer.js' },
  chat_sessions: { owner: 'chat-store.js' }, chat_messages: { owner: 'chat-store.js' }, chat_compactions: { owner: 'chat-store.js' },
  mm_crt_threads: { owner: 'crt-projection.js' }, crt_page_snapshot: { owner: 'crt-projection.js' },
  triage_state: { owner: 'triage.js' }, mute_rules: { owner: 'anti-noise.js' }, search_visited: { owner: 'visited.js' },
  llm_config: { owner: 'llm.js' }, channel_categories: { owner: 'mm-thread-backfill.js' },
  notification_events: { owner: 'notifications.js', migrations: ['migrations.js'] },
  reactions: { owner: 'reactions-store.js' },
  teams: { owner: 'teams-store.js' },
  thread_notification_overrides: { owner: 'thread-notify-overrides.js' },
});

const SPEC_RE = /(?:\b(?:import|export)\s+(?:[^'"\n]*?\bfrom\s+)?|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g;
const DML_RE = /\b(?:INSERT\s+(?:OR\s+[A-Z]+\s+)?INTO|REPLACE\s+INTO|UPDATE\s+(?:OR\s+[A-Z]+\s+)?|DELETE\s+FROM)\s+[`"']?([a-z_][a-z0-9_]*)[`"']?/gi;

function walk(relDir, exts) {
  const base = join(ROOT, relDir);
  if (!existsSync(base)) return [];
  const out = [], stack = [base];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const ent of readdirSync(cur, { withFileTypes: true })) {
      const full = join(cur, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'test') continue;
        stack.push(full);
      } else if (exts.includes(extname(ent.name).slice(1)) && !/\.test\.[a-z]+$/.test(ent.name)) {
        out.push(full);
      }
    }
  }
  return out.sort();
}

function extractSpecs(cleanSrc) {
  const out = [];
  let m;
  SPEC_RE.lastIndex = 0;
  while ((m = SPEC_RE.exec(cleanSrc)) !== null) out.push(m[1]);
  return out;
}

function resolveCore(fromRel, spec, coreSet) {
  if (!spec.startsWith('.')) return null;
  const resolved = toPosix(relative(ROOT, resolve(dirname(join(ROOT, fromRel)), spec)));
  return coreSet.has(resolved) ? resolved : coreSet.has(`${resolved}.js`) ? `${resolved}.js` : null;
}

function checkCoreDag(coreFiles, violations) {
  const coreSet = new Set(coreFiles.map((f) => toPosix(relative(ROOT, f))));
  const graph = new Map(), rawSpecs = new Map();
  for (const full of coreFiles) {
    const rel = toPosix(relative(ROOT, full));
    const specs = extractSpecs(stripComments(readFileSync(full, 'utf8')));
    rawSpecs.set(rel, specs);
    const deps = [];
    for (const sp of specs) {
      if (sp === 'node:sqlite' && basename(rel) !== 'db.js') {
        violations.push({ check: 'sqlite-isolation', file: rel, message: `Прямой импорт node:sqlite разрешён только в db.js (${rel})` });
      }
      const target = resolveCore(rel, sp, coreSet);
      if (target) deps.push(target);
    }
    graph.set(rel, [...new Set(deps)].sort());
  }
  const color = new Map(), stack = [], seenCycles = new Set();
  const dfs = (node) => {
    color.set(node, 1); stack.push(node);
    for (const next of graph.get(node) || []) {
      const st = color.get(next) || 0;
      if (st === 1) {
        const cycle = [...stack.slice(stack.indexOf(next)), next].map((p) => basename(p)).join(' -> ');
        if (!seenCycles.has(cycle)) { seenCycles.add(cycle); violations.push({ check: 'core-dag', file: node, message: `Цикл импортов в mostiq-core: ${cycle}` }); }
      } else if (st === 0) dfs(next);
    }
    stack.pop(); color.set(node, 2);
  };
  for (const node of [...graph.keys()].sort()) if ((color.get(node) || 0) === 0) dfs(node);
  return { graph, rawSpecs };
}

function checkBoundary(relDir, exts, mode, violations) {
  const files = walk(relDir, exts);
  for (const full of files) {
    const rel = toPosix(relative(ROOT, full));
    for (const sp of extractSpecs(stripComments(readFileSync(full, 'utf8')))) {
      if (/^(?:node:)?sqlite$/i.test(sp)) violations.push({ check: 'boundary-sqlite', file: rel, message: `Запрещён импорт ${sp} в ${mode}: ${rel}` });
      if (sp.includes('mostiq-core')) {
        const resolved = sp.startsWith('.') ? toPosix(relative(ROOT, resolve(dirname(full), sp))) : sp;
        const allowed = mode === 'ui' ? UI_ALLOWED.has(resolved) : Boolean(ELECTRON_ALLOWED.get(rel)?.has(resolved));
        if (!allowed) violations.push({ check: 'boundary-domain', file: rel, message: `Запрещён импорт доменного модуля core (${sp}) в ${mode}: ${rel}` });
      }
    }
  }
  return files.length;
}

function checkIndexerWorker(graph, rawSpecs, violations) {
  const full = join(ROOT, WORKER_REL);
  if (!existsSync(full)) { violations.push({ check: 'indexer-worker', file: WORKER_REL, message: 'Отсутствует indexer-worker.js' }); return; }
  const clean = stripComments(readFileSync(full, 'utf8'));
  if (/\bnode:sqlite\b|\bDatabaseSync\b/.test(clean)) violations.push({ check: 'indexer-worker', file: WORKER_REL, message: 'indexer-worker.js не должен использовать node:sqlite / DatabaseSync' });
  if (/\bsetPriority\b/.test(clean)) violations.push({ check: 'indexer-worker', file: WORKER_REL, message: 'indexer-worker.js не должен вызывать setPriority' });
  const seen = new Set([WORKER_REL]), queue = [WORKER_REL];
  while (queue.length > 0) {
    const cur = queue.shift();
    for (const sp of rawSpecs.get(cur) || []) {
      if (/^(?:node:)?sqlite$/i.test(sp)) violations.push({ check: 'indexer-worker', file: cur, message: `Транзитивная зависимость indexer-worker.js от ${sp} через ${cur}` });
    }
    for (const next of graph.get(cur) || []) {
      if (basename(next) === 'db.js') violations.push({ check: 'indexer-worker', file: cur, message: `Транзитивная зависимость indexer-worker.js от db.js через ${cur}` });
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
}

function checkSingleWriter(coreFiles, violations) {
  for (const full of coreFiles) {
    const rel = toPosix(relative(ROOT, full)), file = basename(rel);
    const clean = stripComments(readFileSync(full, 'utf8')), seen = new Set();
    let m;
    DML_RE.lastIndex = 0;
    while ((m = DML_RE.exec(clean)) !== null) {
      const table = m[1].toLowerCase(), rule = TABLE_OWNERS[table];
      if (!rule || seen.has(table)) continue;
      seen.add(table);
      if (file !== rule.owner && !rule.migrations?.includes(file)) {
        violations.push({ check: 'single-writer', file: rel, message: `Таблица ${table} принадлежит ${rule.owner}, запись из ${file} запрещена` });
      }
    }
  }
}

const violations = [];
const coreFiles = walk(CORE_DIR, ['js', 'mjs']);
const { graph, rawSpecs } = checkCoreDag(coreFiles, violations);
const uiCount = checkBoundary('apps/desktop/src', ['ts', 'tsx', 'js', 'jsx'], 'ui', violations);
const electronCount = checkBoundary('apps/desktop/electron', ['mjs', 'cjs', 'js'], 'electron', violations);
checkIndexerWorker(graph, rawSpecs, violations);
checkSingleWriter(coreFiles, violations);
console.log(JSON.stringify({ status: violations.length === 0 ? 'PASS' : 'FAIL', coreFiles: coreFiles.length, uiFiles: uiCount, electronFiles: electronCount, ownedTables: Object.keys(TABLE_OWNERS).length, violations }, null, 2));
process.exit(violations.length === 0 ? 0 : 1);
