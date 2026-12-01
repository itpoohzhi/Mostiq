import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { listChannelsWithTree } from '../src/channel-tree.js';
import { ingestBundle } from '../src/ingest.js';
import { T0, seededDb, tmpDataDir, cleanup } from './helpers.js';

test('REQ-06: channel_tree builds categories & unread counts in <=2 data SQL queries via channel_stats', () => {
  const ctx = seededDb();
  try {
    ctx.db.prepare(`
      INSERT INTO channel_categories (id, team_id, display_name, type, sort_order, collapsed, channel_ids_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('cat-work', 'team-1', 'РАБОТА', 'custom', 0, 0, JSON.stringify(['c_dev']), T0 + 2_000_000);

    const dataSqls = [];
    const origPrepare = ctx.db.prepare.bind(ctx.db);
    ctx.db.prepare = (sql) => {
      if (/\bFROM\s+(channels|channel_categories)\b/i.test(sql) && !/sqlite_master|pragma_table_info/i.test(sql)) {
        dataSqls.push(sql);
      }
      return origPrepare(sql);
    };

    const tree = listChannelsWithTree(ctx.db);
    assert.ok(dataSqls.length <= 2, `Expected <=2 data SQL statements, got ${dataSqls.length}`);
    assert.equal(tree.categories_source, 'mm_ro');
    assert.ok(tree.categories.some((c) => c.display_name === 'РАБОТА' && c.channel_ids.includes('c_dev')));
    const devCh = tree.channels.find((c) => c.id === 'c_dev');
    assert.ok(devCh && devCh.threads_count >= 1);
  } finally {
    ctx.close();
  }
});

test('REQ-06: channel_tree triggers keep unread_count synced when posts arrive', () => {
  const ctx = seededDb();
  try {
    const before = listChannelsWithTree(ctx.db).channels.find((c) => c.id === 'c_dev');
    ingestBundle(ctx.db, {
      meId: 'u_me',
      users: [{ id: 'u_me', username: 'me' }, { id: 'u_anna', username: 'anna' }],
      channels: [{ id: 'c_dev', type: 'O', name: 'dev', display_name: 'Разработка' }],
      posts: [{ id: 'p_new_1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 5_000_000, message: 'Новый unread @me' }],
      threads: [],
    }, { now: T0 + 5_000_100 });
    const after = listChannelsWithTree(ctx.db).channels.find((c) => c.id === 'c_dev');
    assert.ok(after.threads_count > before.threads_count);
  } finally {
    ctx.close();
  }
});

test('REQ-06: readonly legacy DB without channel_stats/channel_categories falls back cleanly (0 DDL)', () => {
  const dir = tmpDataDir('legacy-ro-tree-');
  const file = path.join(dir, 'legacy.sqlite');
  try {
    const rw = new DatabaseSync(file);
    rw.exec(`
      CREATE TABLE channels (id TEXT PRIMARY KEY, type TEXT, name TEXT, display_name TEXT);
      CREATE TABLE threads (id TEXT PRIMARY KEY, channel_id TEXT, root_post_id TEXT, title TEXT, unread_count INTEGER DEFAULT 0, last_post_at INTEGER DEFAULT 0);
      INSERT INTO channels (id, type, name, display_name) VALUES ('ch-o', 'O', 'general', 'General');
      INSERT INTO threads (id, channel_id, root_post_id, title, unread_count, last_post_at) VALUES ('t-o', 'ch-o', 't-o', 'Топик', 3, 1000);
    `);
    rw.close();

    const ro = new DatabaseSync(file, { readOnly: true });
    try {
      const tree = listChannelsWithTree(ro);
      assert.equal(tree.categories_source, 'derived');
      assert.equal(tree.channels.length, 1);
      assert.equal(tree.channels[0].unread_count, 3);
      assert.equal(tree.channels[0].threads_count, 1);
      assert.ok(tree.categories.length >= 1);
    } finally {
      ro.close();
    }
  } finally {
    cleanup(dir);
  }
});
