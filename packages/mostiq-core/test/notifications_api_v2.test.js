import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openDatabase, setMeta, createMuteRule,
  decideNotification, emitNotification, detectAlertChannels, startServer,
} from '../src/index.js';
import { isTextMention } from '../src/notifications.js';
import { createClient as createCliClient } from '../../mostiq-cli/src/client.js';
import { createClient as createMcpClient } from '../../mostiq-mcp/src/client.js';
import { callTool } from '../../mostiq-mcp/src/tools.js';

let tmpDir;
let db;
let srv;
let nowMs = 1_700_000_000_000;

function seedFixture(database) {
  database.prepare("INSERT INTO users(id,username,first_name,last_name,display_name,nickname) VALUES('u-me','alice','Alice','Smith','Alice Smith','ali')").run();
  database.prepare("INSERT INTO users(id,username,first_name,last_name,display_name,nickname) VALUES('u-bob','bob','Bob','Jones','Bob Jones','bobby')").run();
  setMeta(database, 'me_user_id', 'u-me');

  const insCh = database.prepare('INSERT INTO channels(id,type,name,resolved_display_name) VALUES(?,?,?,?)');
  insCh.run('ch-normal', 'O', 'engineering', 'Engineering');
  insCh.run('ch-muted-notify', 'O', 'noise-feed', 'Noise Feed');
  insCh.run('ch-alert', 'O', 'alerts-prod', 'Alerts Prod');
  insCh.run('ch-inc', 'O', 'inc-2026-sev1', 'INC 2026 SEV1');

  const insTh = database.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
  insTh.run('th-normal', 'ch-normal', 'p-1', 'u-bob', 'Deploy checklist', 1, '["u-bob"]', 1000, 2000, 1, 0, 1);
  insTh.run('th-alert', 'ch-alert', 'p-2', 'u-bob', 'DB latency spike', 1, '["u-bob"]', 1000, 2000, 1, 0, 1);
  insTh.run('th-muted', 'ch-muted-notify', 'p-3', 'u-bob', 'Build log spam', 1, '["u-bob"]', 1000, 2000, 1, 0, 1);

  const insPost = database.prepare(`INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,'{}','[]',0,NULL)`);
  insPost.run(1, 'p-1', 'th-normal', 'ch-normal', 'u-bob', 1000, 1000, 'Deploy checklist ready for review', 'deploy checklist ready for review', '');
  insPost.run(2, 'p-2', 'th-alert', 'ch-alert', 'u-bob', 1500, 1500, 'High latency alert on primary DB', 'high latency alert on primary db', '');
  insPost.run(3, 'p-3', 'th-muted', 'ch-muted-notify', 'u-bob', 2000, 2000, 'Build #99 finished', 'build #99 finished', '');
  const insFts = database.prepare('INSERT INTO posts_fts(post_id,thread_id,message_lower) VALUES(?,?,?)');
  insFts.run('p-1', 'th-normal', 'deploy checklist ready for review');
  insFts.run('p-2', 'th-alert', 'high latency alert on primary db');
  insFts.run('p-3', 'th-muted', 'build #99 finished');
}

async function api(route, { method = 'GET', body } = {}) {
  const headers = { authorization: `Bearer ${srv.token}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${srv.url}${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-v2-'));
  db = openDatabase({ dataDir: tmpDir }).db;
  seedFixture(db);
  srv = await startServer({ db, dataDir: tmpDir, port: 0, now: () => nowMs });
});

after(async () => {
  await srv.close();
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Wave 1 Notifications Engine & HTTP/CLI/MCP API', () => {
  it('enforces @me override breaking through both channel and thread mutes', () => {
    createMuteRule(db, { scope: 'channel', channelId: 'ch-normal', reason: 'silence channel' }, { now: nowMs });
    createMuteRule(db, { scope: 'thread', threadId: 'th-normal', reason: 'silence thread' }, { now: nowMs });

    const blocked = decideNotification(db, {
      threadId: 'th-normal', channelId: 'ch-normal', userId: 'u-bob', message: 'FYI update',
    }, { now: nowMs });
    assert.equal(blocked.shouldNotify, false);
    assert.equal(blocked.playSound, false);
    assert.equal(blocked.reason, 'muted:thread');

    const emitted = emitNotification(db, {
      threadId: 'th-normal', channelId: 'ch-normal', postId: 'p-mention', userId: 'u-bob',
      kind: 'reply', message: 'Hey @alice please check this ASAP',
    }, { now: nowMs });
    assert.equal(emitted.suppressed, false);
    assert.equal(emitted.shouldNotify, true);
    assert.equal(emitted.playSound, true);
    assert.equal(emitted.reason, 'mention_override');
    assert.equal(emitted.event.sound, 1);
    assert.equal(emitted.event.decision.reason, 'mention_override');
    assert.ok(Array.isArray(emitted.event.decision.steps));
  });

  it('distinguishes default silent toast vs disabled notify vs alert channel', () => {
    const silent = emitNotification(db, {
      threadId: 'th-muted', channelId: 'ch-muted-notify', postId: 'p-s1', userId: 'u-bob',
      kind: 'reply', message: 'Normal status message',
    }, { now: nowMs + 5000 });
    assert.equal(silent.shouldNotify, true);
    assert.equal(silent.playSound, false);
    assert.equal(silent.reason, 'default_silent');
    assert.equal(silent.event.sound, 0);

    db.prepare('UPDATE channels SET notify_enabled = 0 WHERE id = ?').run('ch-muted-notify');
    const disabled = decideNotification(db, {
      threadId: 'th-muted', channelId: 'ch-muted-notify', userId: 'u-bob', message: 'Muted notify',
    }, { now: nowMs + 10_000 });
    assert.equal(disabled.shouldNotify, false);
    assert.equal(disabled.playSound, false);
    assert.equal(disabled.reason, 'channel_notify_disabled');

    const alert = emitNotification(db, {
      threadId: 'th-alert', channelId: 'ch-alert', postId: 'p-a1', userId: 'u-bob',
      kind: 'alert', message: 'Database CPU 99%',
    }, { now: nowMs + 15_000 });
    assert.equal(alert.shouldNotify, true);
    assert.equal(alert.playSound, true);
    assert.equal(alert.reason, 'alert_channel');
    assert.equal(alert.event.sound, 1);
  });

  it('detects alert* and inc* channels case-insensitively and applies on request', () => {
    const dry = detectAlertChannels(db, { apply: false });
    assert.deepEqual(dry.matched.map((m) => m.id).sort(), ['ch-alert', 'ch-inc']);
    assert.equal(dry.updated, 0);

    const applied = detectAlertChannels(db, { apply: true });
    assert.equal(applied.updated, 2);
    const chInc = db.prepare('SELECT is_alert FROM channels WHERE id = ?').get('ch-inc');
    const chNorm = db.prepare('SELECT is_alert FROM channels WHERE id = ?').get('ch-normal');
    assert.equal(chInc.is_alert, 1);
    assert.equal(chNorm.is_alert, 0);
  });

  it('serves /me, /search/visited, /channels/:id/notifications, /settings/llm without leaking token', async () => {
    const me = await api('/api/v1/me');
    assert.equal(me.status, 200);
    assert.equal(me.data.me_id, 'u-me');
    assert.equal(me.data.user.username, 'alice');

    const mark = await api('/api/v1/search/visited', { method: 'POST', body: { thread_id: 'th-normal', query: 'Deploy' } });
    assert.equal(mark.status, 200);
    assert.equal(mark.data.visited, true);

    const searchRes = await api('/api/v1/search?q=Deploy&llm=1');
    assert.equal(searchRes.status, 200);
    const hit = searchRes.data.items.find((i) => i.thread_id === 'th-normal');
    assert.equal(hit.visited, true);
    assert.ok(typeof hit.llm_status === 'string');

    const chPatch = await api('/api/v1/channels/ch-normal/notifications', {
      method: 'PATCH', body: { notify_enabled: 1, sound_enabled: 1, is_alert: 0 },
    });
    assert.equal(chPatch.status, 200);
    assert.equal(chPatch.data.channel.sound_enabled, 1);

    const secretToken = 'sk-secret-wave1-token-999';
    const llmPatch = await api('/api/v1/settings/llm', {
      method: 'PATCH', body: { enabled: true, model: 'qwen2.5:14b', token: secretToken },
    });
    assert.equal(llmPatch.status, 200);
    assert.equal(llmPatch.data.has_token, true);
    assert.equal(JSON.stringify(llmPatch.data).includes(secretToken), false);

    const llmGet = await api('/api/v1/settings/llm');
    assert.equal(llmGet.status, 200);
    assert.equal(llmGet.data.has_token, true);
    assert.equal(llmGet.data.settings.model, 'qwen2.5:14b');
    assert.equal(JSON.stringify(llmGet.data).includes(secretToken), false);

    const cli = createCliClient({ baseUrl: srv.url, token: srv.token, timeoutMs: 5000 });
    const mcp = createMcpClient({ baseUrl: srv.url, token: srv.token, timeoutMs: 5000 });
    assert.equal((await cli.me()).me_id, 'u-me');
    assert.equal((await callTool(mcp, 'mostiq_llm_settings', { action: 'get' })).has_token, true);
    assert.equal((await callTool(mcp, 'mostiq_detect_alerts', { apply: false })).matched.length, 2);

    const chList = await api('/api/v1/channels');
    assert.equal(chList.status, 200);
    assert.equal(chList.data.channels.length, 4);
    const chThreads = await api('/api/v1/channels/ch-normal/threads');
    assert.equal(chThreads.status, 200);
    assert.equal(chThreads.data.items.length, 1);
    assert.equal(chThreads.data.items[0].thread_id, 'th-normal');

    assert.equal(isTextMention('Привет @alice.', 'alice'), true);
    assert.equal(isTextMention('Привет @alice-', 'alice'), true);
    assert.equal(isTextMention('Привет @alice.smith', 'alice'), false);

    const t0 = Date.now() + 10_000;
    const d1 = emitNotification(db, { threadId: 'th-burst-test', channelId: 'ch-inc', userId: 'u-bob', kind: 'reply', message: 'msg1' }, { now: t0 });
    const d2 = emitNotification(db, { threadId: 'th-burst-test', channelId: 'ch-inc', userId: 'u-carol', kind: 'reply', message: 'msg2' }, { now: t0 + 100 });
    assert.equal(d1.suppressed, false);
    assert.equal(d2.suppressed, true);
    assert.match(d2.reason, /^debounced:/);
  });
});
