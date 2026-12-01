// Детерминированный benchmark на 416 239 постах / 88 000 тредах (seed=42, EXPLAIN QUERY PLAN, RO fallback).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../packages/mostiq-core/src/schema.js';
import { loadThreadWindow } from '../packages/mostiq-core/src/thread-window.js';
import { listChannelsWithTree } from '../packages/mostiq-core/src/channel-tree.js';
import { search } from '../packages/mostiq-core/src/search.js';

function createPrng(seed = 42) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-bench-416k-'));
const dbPath = path.join(tmpDir, 'bench.sqlite');
const oldDbPath = path.join(tmpDir, 'old-ro.sqlite');

try {
  const rand = createPrng(42);
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA temp_store=MEMORY;');
  migrate(db);

  db.exec('BEGIN');
  const insChan = db.prepare('INSERT INTO channels (id, team_id, type, name, display_name, resolved_display_name, is_muted, updated_at) VALUES (?,?,?,?,?,?,?,?)');
  for (let c = 0; c < 90; c++) {
    const typ = c < 50 ? 'O' : c < 75 ? 'P' : c < 85 ? 'D' : 'G';
    insChan.run(`ch-${c}`, 'team-1', typ, `ch-${c}`, `Channel ${c}`, `Channel ${c}`, c % 15 === 0 ? 1 : 0, 1700000000000 + c);
  }
  const insThr = db.prepare('INSERT INTO threads (id, channel_id, root_post_id, author_id, title, reply_count, first_post_at, last_post_at, unread_count, is_following) VALUES (?,?,?,?,?,?,?,?,?,?)');
  for (let t = 0; t < 88000; t++) {
    const replies = t === 42 ? 1444 : 3;
    insThr.run(`th-${t}`, `ch-${t % 90}`, `p-${t}-0`, 'u1', `Thread ${t}`, replies, 1700000000000 + t, 1700000000000 + t + replies * 1000, t % 20 === 0 ? 1 : 0, 1);
  }
  const insPost = db.prepare('INSERT INTO posts (id, thread_id, channel_id, user_id, create_at, message, message_lower) VALUES (?,?,?,?,?,?,?)');
  for (let i = 0; i < 1445; i++) {
    const msg = `Zipf post #${i} sample ${rand().toFixed(4)}`;
    insPost.run(`p-42-${i}`, 'th-42', 'ch-42', i % 3 === 0 ? 'me' : 'u1', 1700000000000 + i * 1000, msg, msg.toLowerCase());
  }
  for (let k = 0; k < 416239 - 1445; k++) {
    const tid = `th-${(k % 87999) + (k % 87999 >= 42 ? 1 : 0)}`;
    insPost.run(`p-b-${k}`, tid, `ch-${k % 90}`, 'u2', 1700000100000 + k, `Bulk ${k}`, `bulk ${k}`);
  }
  db.exec('COMMIT');

  const eqpB = db.prepare('EXPLAIN QUERY PLAN SELECT seq, id FROM posts WHERE thread_id = ? AND (create_at, seq) < (?, ?) ORDER BY create_at DESC, seq DESC LIMIT 100').all('th-42', 1700000050000, 51);
  const eqpA = db.prepare('EXPLAIN QUERY PLAN SELECT seq, id FROM posts WHERE thread_id = ? AND (create_at, seq) >= (?, ?) ORDER BY create_at ASC, seq ASC LIMIT 100').all('th-42', 1700000050000, 51);
  const eqpTxt = JSON.stringify({ eqpB, eqpA });
  assert.equal(/SCAN posts\b/i.test(eqpTxt), false, `Unexpected SCAN posts: ${eqpTxt}`);
  assert.equal(/TEMP B-TREE/i.test(eqpTxt), false, `Unexpected TEMP B-TREE: ${eqpTxt}`);

  const measure = (fn, warmup = 5, runs = 30) => {
    for (let i = 0; i < warmup; i++) fn();
    const xs = [];
    for (let i = 0; i < runs; i++) { const t0 = performance.now(); fn(); xs.push(performance.now() - t0); }
    xs.sort((a, b) => a - b);
    return { p50: xs[Math.floor(runs * 0.5)], p95: xs[Math.ceil(runs * 0.95) - 1], max: xs[runs - 1] };
  };

  const focusMetrics = measure(() => loadThreadWindow(db, 'th-42', { focusPostId: 'p-42-50', limit: 200 }));
  assert.ok(focusMetrics.p95 < 15.0, `focus p95=${focusMetrics.p95} >= 15ms`);

  const treeMetrics = measure(() => listChannelsWithTree(db));
  assert.ok(treeMetrics.p95 < 30.0, `tree p95=${treeMetrics.p95} >= 30ms`);

  const freqSearch = measure(() => search(db, 'zi', { limit: 30, maxDurationMs: 2000 }), 2, 10);
  const rareSearch = search(db, 'ъы', { limit: 30, maxDurationMs: 120 });

  // Old RO DB fallback check (drop channel_stats & channel_categories on copy)
  db.close();
  fs.copyFileSync(dbPath, oldDbPath);
  const rwOld = new DatabaseSync(oldDbPath);
  rwOld.exec('DROP TRIGGER IF EXISTS trg_threads_stats_ins; DROP TRIGGER IF EXISTS trg_threads_stats_upd; DROP TRIGGER IF EXISTS trg_threads_stats_del; DROP TABLE IF EXISTS channel_stats; DROP TABLE IF EXISTS channel_categories;');
  rwOld.close();
  const roOld = new DatabaseSync(oldDbPath, { readOnly: true });
  const roFallbackMetrics = measure(() => listChannelsWithTree(roOld), 2, 5);
  roOld.close();

  console.log(JSON.stringify({
    ok: true,
    posts: 416239,
    threads: 88000,
    channels: 90,
    eqp_clean: true,
    focus_p50_ms: Number(focusMetrics.p95.toFixed(3)),
    focus_max_ms: Number(focusMetrics.max.toFixed(3)),
    tree_channel_stats_p95_ms: Number(treeMetrics.p95.toFixed(3)),
    legacy_ro_fallback_p95_ms: Number(roFallbackMetrics.p95.toFixed(3)),
    bigram_freq_p95_ms: Number(freqSearch.p95.toFixed(3)),
    bigram_rare_partial: rareSearch.partial_results,
  }, null, 2));
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
