import test from 'node:test';
import assert from 'node:assert/strict';
import { seededDb, T0 } from './helpers.js';
import { buildInbox } from '../src/inbox.js';
import { listRepliedChannelThreads } from '../src/channel-feed.js';
import { readSnapshotSlice } from '../src/crt-slice.js';

function projections(ctx) {
  return [
    buildInbox(ctx.db, { tab: 'all_threads', source: 'local' }).items.find((row) => row.thread_id === 'p1'),
    listRepliedChannelThreads(ctx.db, 'c_dev').threads.find((row) => row.thread_id === 'p1'),
    readSnapshotSlice(ctx.db, 's1', 0, 20).items.find((row) => row.thread_id === 'p1'),
  ];
}

for (const variant of ['webhook', 'bot', 'attachment', 'human', 'malformed']) {
  test(`UX-v20: ${variant} — actor во всех трёх проекциях`, (t) => {
    const ctx = seededDb(); t.after(() => ctx.close());
    const webhook = variant === 'webhook' || variant === 'attachment';
    const props = variant === 'webhook'
      ? { from_webhook: 'true', override_username: 'Deploy Bot', override_icon_url: 'https://example.org/bot.png' }
      : variant === 'attachment' ? { from_webhook: true, attachments: [{ author_name: 'Alert Bot', text: 'alarm' }] } : {};
    ctx.db.prepare('UPDATE posts SET props_json = ?, type = ? WHERE id = ?')
      .run(variant === 'malformed' ? '{broken' : JSON.stringify(props), variant === 'attachment' ? 'slack_attachment' : '', 'p1');
    if (variant === 'bot') ctx.db.prepare('UPDATE users SET is_bot = 1 WHERE id = ?').run('u_anna');
    ctx.db.prepare('INSERT INTO mm_crt_threads (thread_id, channel_id, root_post_id, reply_count, last_post_at, activity_at) VALUES (?, ?, ?, ?, ?, ?)').run('p1', 'c_dev', 'p1', 4, T0, T0);
    ctx.db.prepare('INSERT INTO crt_page_snapshot (snapshot_id, pos, query_hash, thread_id, activity_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run('s1', 1, 'hash', 'p1', T0, T0 + 1000);
    const rows = projections(ctx);
    for (const row of rows) {
      assert.ok(row);
      assert.equal(row.is_bot, webhook || variant === 'bot');
      assert.equal(row.from_webhook, webhook);
      assert.equal(row.author_id, webhook ? null : 'u_anna');
      assert.equal(row.author_name, variant === 'webhook' ? 'Deploy Bot' : variant === 'attachment' ? 'Alert Bot' : 'Анна Иванова');
      assert.equal(row.override_icon_url, variant === 'webhook' ? 'https://example.org/bot.png' : null);
    }
  });
}

for (const props of [
  { override_username: 'Grafana' },
  { from_webhook: true }, { from_webhook: 'true' },
  { from_bot: true }, { from_bot: 'true' },
  { attachments: [{ color: 'danger', title: '[FIRING] API down', text: 'Error 503' }] },
  { attachments: [{ color: 'good', fallback: '[RESOLVED] API recovered' }] },
]) {
  test(`UX-v20.1: непустой slack_attachment распознаёт сигнал ${JSON.stringify(props)}`, (t) => {
    const ctx = seededDb(); t.after(() => ctx.close());
    ctx.db.prepare('UPDATE posts SET message = ?, type = ?, props_json = ? WHERE id = ?')
      .run('Monitoring event', 'slack_attachment', JSON.stringify(props), 'p1');
    const row = buildInbox(ctx.db, { tab: 'all_threads', source: 'local' }).items.find((item) => item.thread_id === 'p1');
    assert.equal(row.is_bot, true);
    assert.equal(row.from_webhook, true);
    assert.equal(row.author_id, null);
  });
}

test('UX-v20.1: человеческий link-unfurl не становится ботом', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  ctx.db.prepare('UPDATE posts SET type = ?, props_json = ? WHERE id = ?')
    .run('slack_attachment', JSON.stringify({ attachments: [{ title: 'Документация', text: 'Описание', color: 'good' }] }), 'p1');
  const row = buildInbox(ctx.db, { tab: 'all_threads', source: 'local' }).items.find((item) => item.thread_id === 'p1');
  assert.equal(row.is_bot, false);
  assert.equal(row.author_id, 'u_anna');
});

for (const [propsJson, expectedBot] of [
  ['{"attachments":[null,{"color":"#d00","title":"[FIRING] cpu"}]}', true],
  ['{"attachments":[null]}', false],
]) {
  test(`UX-v20.1: null во вложениях безопасен, bot=${expectedBot}`, (t) => {
    const ctx = seededDb(); t.after(() => ctx.close());
    ctx.db.prepare('UPDATE posts SET message = ?, type = ?, props_json = ? WHERE id = ?')
      .run('Monitoring event', 'slack_attachment', propsJson, 'p1');
    let row;
    assert.doesNotThrow(() => {
      row = buildInbox(ctx.db, { tab: 'all_threads', source: 'local' }).items.find((item) => item.thread_id === 'p1');
    });
    assert.equal(row.is_bot, expectedBot);
    assert.equal(row.from_webhook, expectedBot);
    assert.equal(row.author_id, expectedBot ? null : 'u_anna');
  });
}
