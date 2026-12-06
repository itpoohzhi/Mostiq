// Инварианты UX-v18 REQ-04 (индексатор): один persistent Worker, FTS на триггерах, read-only MM, лимиты LOC.
// Контракт check-invariants.mjs: `export function check(rootDir)` → string[] (пустой массив = гейт пройден).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const CORE = 'packages/mostiq-core/src';
const MAX_LOC = {
  'indexer.js': 250, 'indexer-supervisor.js': 250, 'indexer-bg-worker.js': 280, 'indexer-apply.js': 220, 'indexer-plan.js': 200,
  'indexer-mm-client.js': 200, 'indexer-incremental.js': 180, 'indexer-discovery.js': 150, 'indexer-user-hydrate.js': 150,
  'indexer-boot.js': 120, 'schema-v4.js': 250, 'fts-repair.js': 220, 'db-busy-retry.js': 100,
};
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

export function check(rootDir) {
  const out = [];
  const read = (rel) => {
    const full = join(rootDir, CORE, rel);
    if (!existsSync(full)) { out.push(`indexer-invariants: отсутствует ${CORE}/${rel}`); return ''; }
    return readFileSync(full, 'utf8');
  };
  const src = Object.fromEntries(Object.keys(MAX_LOC).map((name) => [name, read(name)]));
  for (const [name, text] of Object.entries(src)) {
    const loc = text.split('\n').length;
    if (text && loc > MAX_LOC[name]) out.push(`indexer-invariants: ${name} ${loc} LOC > ${MAX_LOC[name]}`);
  }
  const worker = strip(read('indexer-worker.js'));
  if (/node:sqlite|DatabaseSync|setPriority/.test(worker)) out.push('indexer-invariants: indexer-worker.js должен оставаться без node:sqlite/DatabaseSync/setPriority');
  const sup = strip(src['indexer-supervisor.js']);
  if (!/new Worker\(/.test(sup) || !/if \(s\.worker\) return/.test(sup)) out.push('indexer-invariants: supervisor обязан держать инвариант «не более одного Worker»');
  if (!/\.unref\(\)/.test(sup)) out.push('indexer-invariants: Worker должен быть unref()');
  if (!/maxOldGenerationSizeMb/.test(sup)) out.push('indexer-invariants: нет resourceLimits.maxOldGenerationSizeMb у Worker');
  const bg = strip(read('indexer-bg-worker.js'));
  if (/\bsetInterval\s*\(/.test(bg)) out.push('indexer-invariants: bg-worker не должен использовать setInterval (только управляемый цикл)');
  if (!/incrementalQueue/.test(bg) || !/backfillQueue/.test(bg)) out.push('indexer-invariants: bg-worker обязан обрабатывать backfill И incremental очереди');
  const plan = strip(src['indexer-plan.js']);
  if (!/RSS_SOFT_BYTES|HEAP_SOFT_BYTES/.test(plan) || /RSS_HARD|STOP_BYTES/.test(plan)) out.push('indexer-invariants: RSS-бюджет должен быть мягким recycle, а не вечным стопом');
  const mm = strip(read('mm-allowlist.js'));
  if (!/'users_ids'/.test(mm) || /segments:\s*\['api',\s*'v4',\s*'posts'\]/.test(mm)) out.push('indexer-invariants: allowlist обязан разрешать POST /users/ids и не разрешать POST /posts');
  for (const rel of ['mm-post-upsert.js', 'mm-thread-backfill.js', 'ingest.js']) {
    const text = strip(read(rel));
    if (/(INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM)\s+posts_fts\s*(\(|WHERE)(?![^;]*rowid)/i.test(text) && rel !== 'ingest.js') {
      out.push(`indexer-invariants: ${rel} не должен вручную писать в posts_fts (FTS ведут триггеры v4)`);
    }
  }
  const triggers = strip(read('fts-repair.js'));
  for (const name of ['posts_fts_ai', 'posts_fts_au', 'posts_fts_ad']) {
    if (!triggers.includes(name)) out.push(`indexer-invariants: нет триггера ${name}`);
  }
  if (!/new\.seq/.test(triggers)) out.push('indexer-invariants: триггеры FTS обязаны использовать rowid = posts.seq');
  const progress = strip(read('indexer-progress.js'));
  if (!/degraded_channels/.test(progress) || !/c\.degraded === 0/.test(progress)) out.push('indexer-invariants: прогресс обязан считать degraded отдельно и давать 100% только без ошибок');
  return out;
}
