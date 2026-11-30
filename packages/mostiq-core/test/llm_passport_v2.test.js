import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  readLlmToken, writeLlmToken, hasLlmToken,
} from '../src/secret-store.js';
import { assertSafeLlmUrl, safeLlmFetch } from '../src/egress-policy.js';
import { getLlmConfig, saveLlmConfig, enrichThread } from '../src/llm.js';
import { ensurePassport, updatePassport, applyLlmSuggestion } from '../src/passport.js';
import { assistSearch } from '../src/search-assist.js';

import { DatabaseSync as Database } from 'node:sqlite';
import { migrate } from '../src/schema.js';

test('secret store is local, mode 0600, and config has no raw token', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mostiq-secret-'));
  writeLlmToken(dir, 'secret-value');
  assert.equal(readLlmToken(dir), 'secret-value');
  assert.equal(hasLlmToken(dir), true);
  assert.equal(statSync(path.join(dir, 'llm-token')).mode & 0o777, 0o600);
  assert.throws(() => writeLlmToken(path.join(dir, 'Мой диск'), 'x'));
});

test('egress policy allows approved URLs and blocks unsafe destinations', async () => {
  assertSafeLlmUrl('https://litellm.eye.salute.ru/v1');
  assertSafeLlmUrl('http://127.0.0.1:1234/v1');
  assert.throws(() => assertSafeLlmUrl('http://example.com'));
  const lookup = async (host) => [{ address: host.includes('169.254') ? host : '1.1.1.1' }];
  await assert.rejects(() => safeLlmFetch(
    'https://169.254.169.254/v1', {}, { lookupImpl: lookup, fetchImpl: async () => ({ ok: true }) },
  ));
  await assert.rejects(() => safeLlmFetch(
    'https://[::ffff:169.254.169.254]/v1', {}, {
      lookupImpl: lookup, fetchImpl: async () => ({ ok: true }),
    },
  ));
  let options;
  await safeLlmFetch('https://litellm.eye.salute.ru/v1', {}, {
    lookupImpl: async () => [{ address: '1.1.1.1' }],
    fetchImpl: async (_, init) => { options = init; return { ok: true }; },
  });
  assert.equal(options.redirect, 'error');
});

test('passport protects title and manual fields from LLM', { skip: !Database }, () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,channel_id TEXT);
    CREATE TABLE posts(thread_id TEXT,seq INTEGER,message TEXT,create_at INTEGER,user_id TEXT);
    CREATE TABLE thread_passports(
      thread_id TEXT PRIMARY KEY,title TEXT,title_locked INTEGER,title_source TEXT,gist TEXT,
      pain_points_json TEXT,status TEXT,decisions_json TEXT,next_steps_json TEXT,
      llm_model TEXT,enriched_at INTEGER,updated_at INTEGER)`);
  db.prepare('INSERT INTO threads VALUES(?,?,?)').run('t1', 'Old', 'c');
  ensurePassport(db, 't1');
  updatePassport(db, 't1', { title: 'Manual', gist: 'Human' }, { source: 'manual' });
  applyLlmSuggestion(db, 't1', { title: 'LLM', gist: 'Generated', status: 'done' });
  const row = db.prepare('SELECT * FROM thread_passports WHERE thread_id=?').get('t1');
  assert.equal(row.title, 'Manual');
  assert.equal(row.gist, 'Human');
  assert.equal(row.title_locked, 1);
});

test('enrichment is incremental and search assist falls back', { skip: !Database }, async () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,channel_id TEXT);
    CREATE TABLE posts(thread_id TEXT,seq INTEGER,message TEXT,create_at INTEGER,user_id TEXT);
    CREATE TABLE thread_passports(
      thread_id TEXT PRIMARY KEY,title TEXT,title_locked INTEGER,title_source TEXT,gist TEXT,
      pain_points_json TEXT,status TEXT,decisions_json TEXT,next_steps_json TEXT,
      llm_model TEXT,enriched_at INTEGER,updated_at INTEGER)`);
  db.prepare('INSERT INTO threads VALUES(?,?,?)').run('t1', 'Old', 'c');
  db.prepare('INSERT INTO posts VALUES(?,?,?,?,?)').run('t1', 1, 'one', 1, 'u');
  let batches = [];
  const client = {
    async chat({ messages }) {
      batches.push(messages[1].content);
      return { content: '{"gist":"ok","status":"triaged"}', model: 'test' };
    },
  };
  await enrichThread(db, 't1', { client });
  db.prepare('INSERT INTO posts VALUES(?,?,?,?,?)').run('t1', 2, 'two', 2, 'u');
  await enrichThread(db, 't1', { client });
  assert.equal(batches.length, 2);
  assert.match(batches[1], /two/);
  const fallback = await assistSearch({
    query: 'x', results: [{ id: 1 }], client: { chat: async () => { throw new Error('offline'); } },
  });
  assert.equal(fallback.llm_status, 'fallback');
  assert.deepEqual(fallback.results, [{ id: 1 }]);
});

test('egress policy handles IPv4-mapped IPv6 hex and dotted forms', async () => {
  assert.equal(assertSafeLlmUrl('http://[::ffff:7f00:1]:1234/v1').hostname, '[::ffff:7f00:1]');
  assert.throws(() => assertSafeLlmUrl('https://[::ffff:a9fe:a9fe]/v1'), /LLM_BLOCKED_HOST/);
  assert.throws(() => assertSafeLlmUrl('https://[::ffff:169.254.169.254]/v1'), /LLM_BLOCKED_HOST/);
  assert.throws(() => assertSafeLlmUrl('https://[::ffff:0a00:0001]/v1'), /LLM_BLOCKED_HOST/);
  assert.throws(() => assertSafeLlmUrl('https://198.18.0.1/v1'), /LLM_BLOCKED_HOST/);
  assert.throws(() => assertSafeLlmUrl('https://192.0.0.1/v1'), /LLM_BLOCKED_HOST/);
  assert.throws(() => assertSafeLlmUrl('https://[64:ff9b::a9fe:a9fe]/v1'), /LLM_BLOCKED_HOST/);
  assert.throws(() => assertSafeLlmUrl('https://[2002:a9fe:a9fe::]/v1'), /LLM_BLOCKED_HOST/);
  await assert.rejects(
    () => safeLlmFetch('https://attacker.example:8787/v1/chat/completions', {}, {
      lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
    }),
    /LLM_BLOCKED_HOST/,
  );
  await assert.rejects(
    () => safeLlmFetch('http://localhost:1234/v1/chat/completions', {}, {
      lookupImpl: async () => [{ address: '8.8.8.8', family: 4 }],
    }),
    /LLM_BLOCKED_HOST/,
  );
});
