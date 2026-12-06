// UX v5 Batch 1: добор родителей цитат вне окна, reply_to_* в ленте канала, post_id/click в уведомлениях.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { buildReplyMetaIndex, enrichReplyMeta, resolveQuoteTargetId } from '../src/reply-meta.js';
import { buildNotificationDto, MAX_BODY_CODE_POINTS, MAX_DTO_BYTES } from '../src/notification-dto.js';
import { mapEvent } from '../src/notifications.js';

function miniDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, first_name TEXT, last_name TEXT, display_name TEXT, nickname TEXT);
CREATE TABLE posts (id TEXT PRIMARY KEY, thread_id TEXT, channel_id TEXT, user_id TEXT, message TEXT, props_json TEXT, seq INTEGER DEFAULT 0, create_at INTEGER DEFAULT 0);`);
  return db;
}

function insertPost(db, { id, threadId, channelId = 'c1', userId = 'u1', message = '', props = {} }) {
  db.prepare('INSERT INTO posts (id, thread_id, channel_id, user_id, message, props_json) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, threadId, channelId, userId, message, JSON.stringify(props));
}

function insertUser(db, id, fields = {}) {
  db.prepare('INSERT INTO users (id, username, first_name, last_name, display_name, nickname) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, fields.username ?? '', fields.first_name ?? '', fields.last_name ?? '', fields.display_name ?? '', fields.nickname ?? '');
}

const windowRow = (id, threadId, props, message = 'ответ') => ({
  id, thread_id: threadId, user_id: 'u1', message, props_json: JSON.stringify(props),
});

test('resolveQuoteTargetId: root fallback только по флагу и без самоцитаты', () => {
  const root = { id: 'r1', thread_id: 'r1', props_json: '{}' };
  const reply = { id: 'p2', thread_id: 'r1', props_json: JSON.stringify({ root_id: 'r1' }) };
  const direct = { id: 'p3', thread_id: 'r1', props_json: JSON.stringify({ root_id: 'r1', reply_to_post_id: 'p2' }) };
  assert.equal(resolveQuoteTargetId(root), '');
  assert.equal(resolveQuoteTargetId(root, { includeRootFallback: true }), '');
  assert.equal(resolveQuoteTargetId(reply), '');
  assert.equal(resolveQuoteTargetId(reply, { includeRootFallback: true }), 'r1');
  assert.equal(resolveQuoteTargetId(direct, { includeRootFallback: true }), 'p2');
});

test('buildReplyMetaIndex без extraById работает строго по rows (обратная совместимость)', () => {
  const rows = [windowRow('p2', 'r1', { reply_to_post_id: 'r1' })];
  const index = buildReplyMetaIndex(rows, {});
  assert.deepEqual(index.get('p2'), {
    reply_to_post_id: 'r1', reply_to_missing: true, reply_to_author: '', reply_to_excerpt: '',
  });
});

test('enrichReplyMeta добирает родителя вне окна из локальной posts', () => {
  const db = miniDb();
  insertUser(db, 'u2', { username: 'petr', display_name: 'Пётр Смирнов' });
  insertPost(db, { id: 'parent1', threadId: 'parent1', userId: 'u2', message: 'Родитель **вне** окна' });
  const rows = [windowRow('child1', 'parent1', { root_id: 'parent1', reply_to_post_id: 'parent1' })];
  assert.equal(buildReplyMetaIndex(rows, {}).get('child1').reply_to_missing, true);
  const meta = enrichReplyMeta(db, rows, {}).get('child1');
  assert.equal(meta.reply_to_post_id, 'parent1');
  assert.equal(meta.reply_to_missing, false);
  assert.equal(meta.reply_to_author, 'Пётр Смирнов');
  assert.equal(meta.reply_to_excerpt, 'Родитель вне окна');
  db.close();
});

test('enrichReplyMeta: несуществующий родитель остаётся missing, корень без самоцитаты', () => {
  const db = miniDb();
  const rows = [
    windowRow('ghostChild', 'r1', { reply_to_post_id: 'ghost' }),
    windowRow('r1', 'r1', {}),
  ];
  const index = enrichReplyMeta(db, rows, { includeRootFallback: true });
  assert.equal(index.get('ghostChild').reply_to_missing, true);
  assert.equal(index.has('r1'), false);
  db.close();
});

test('enrichReplyMeta добирает >400 родителей параметризованными чанками', () => {
  const db = miniDb();
  const rows = [];
  for (let i = 0; i < 420; i += 1) {
    insertPost(db, { id: `par${i}`, threadId: `par${i}`, userId: 'u2', message: `текст ${i}` });
    rows.push(windowRow(`chi${i}`, `par${i}`, { reply_to_post_id: `par${i}` }));
  }
  const index = enrichReplyMeta(db, rows, {});
  assert.equal(index.size, 420);
  for (let i = 0; i < 420; i += 1) {
    assert.equal(index.get(`chi${i}`).reply_to_missing, false);
    assert.equal(index.get(`chi${i}`).reply_to_excerpt, `текст ${i}`);
  }
  db.close();
});

async function openSchemaDb() {
  const { openMemoryDatabase } = await import('../src/index.js');
  return openMemoryDatabase();
}

function seedFeed(db) {
  db.prepare('INSERT INTO users (id, username, display_name) VALUES (?, ?, ?)').run('u1', 'u1', 'User 1');
  db.prepare('INSERT INTO users (id, username, display_name) VALUES (?, ?, ?)').run('u2', 'u2', 'User 2');
  db.prepare('INSERT INTO channels (id, team_id, name, resolved_display_name, type) VALUES (?, ?, ?, ?, ?)').run('chan1', 't1', 'devops_support', 'devops_support', 'O');
  db.prepare('INSERT INTO channels (id, team_id, name, resolved_display_name, type) VALUES (?, ?, ?, ?, ?)').run('chan2', 't1', 'other', 'other', 'O');
  db.prepare('INSERT INTO threads (id, channel_id, root_post_id, author_id, title, reply_count, first_post_at, last_post_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('p1', 'chan1', 'p1', 'u1', 'Тред', 2, 1, 3);
  const ins = db.prepare('INSERT INTO posts (id, thread_id, channel_id, user_id, message, message_lower, props_json, create_at, update_at, seq) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run('p1', 'p1', 'chan1', 'u1', 'Корень треда', 'корень треда', '{}', 1, 1, 1);
  ins.run('p2', 'p1', 'chan1', 'u1', 'Ответ на корень', 'ответ на корень', JSON.stringify({ root_id: 'p1' }), 2, 2, 2);
  ins.run('p3', 'p1', 'chan1', 'u1', 'Ответ на родителя', 'ответ на родителя', JSON.stringify({ root_id: 'p1', reply_to_post_id: 'x9' }), 3, 3, 3);
  ins.run('x9', 'x9', 'chan2', 'u2', 'родитель вне окна канала', 'родитель вне окна канала', '{}', 1, 1, 4);
  return true;
}

test('listChannelPosts отдаёт reply_to_* и добирает родителя вне окна канала', async (t) => {
  const db = await openSchemaDb();
  if (!db || !seedFeed(db)) { t.skip('схема Core недоступна в этом окружении'); return; }
  const { listChannelPosts } = await import('../src/channel-feed.js');
  const feed = listChannelPosts(db, 'chan1', { limit: 50 });
  const byId = new Map(feed.posts.map((p) => [p.id, p]));
  assert.equal(byId.get('p1').reply_to_post_id, '');
  assert.equal(byId.get('p2').reply_to_post_id, 'p1');
  assert.equal(byId.get('p2').reply_to_missing, false);
  assert.equal(byId.get('p2').reply_to_excerpt, 'Корень треда');
  assert.equal(byId.get('p2').props.root_id, 'p1');
  assert.equal(byId.get('p3').reply_to_post_id, 'x9');
  assert.equal(byId.get('p3').reply_to_missing, false);
  assert.equal(byId.get('p3').reply_to_excerpt, 'родитель вне окна канала');
  assert.equal(typeof byId.get('p3').reply_to_author, 'string');
  db.close?.();
});

test('buildNotificationDto: post_id и click.post_id выживают при максимальном бюджете', () => {
  const dto = buildNotificationDto({
    id: 'ntf1', thread_id: 'th1', channel_id: 'ch1', team_id: 'tm1', post_id: 'post1',
    channel_type: 'O', channel_name: 'devops_support', author_name: 'Сергей Сафронов',
    thread_title: 'T'.repeat(600), message: 'ы'.repeat(5000),
    attachments: Array.from({ length: 400 }, (_, i) => ({ name: `file-${i}-${'x'.repeat(150)}` })),
  });
  assert.equal(dto.post_id, 'post1');
  assert.equal(dto.is_dm, false);
  assert.deepEqual(dto.click, { kind: 'thread', team_id: 'tm1', channel_id: 'ch1', thread_id: 'th1', post_id: 'post1' });
  assert.ok(Array.from(dto.body).length <= MAX_BODY_CODE_POINTS);
  assert.ok(Buffer.byteLength(JSON.stringify(dto), 'utf8') <= MAX_DTO_BYTES);
});

test('buildNotificationDto: ЛС и небезопасный post_id', () => {
  const dm = buildNotificationDto({ thread_id: 'th1', channel_id: 'ch1', channel_type: 'D', post_id: 'p1', author_name: 'Пётр' });
  assert.equal(dm.is_dm, true);
  assert.equal(dm.channel_name, 'Пётр');
  assert.equal(dm.click.post_id, 'p1');
  const bad = buildNotificationDto({ thread_id: 'th1', post_id: 'https://evil/x y' });
  assert.equal(bad.post_id, '');
  assert.equal(bad.click.post_id, '');
});

test('mapEvent: legacy payload берёт post_id из колонки строки', () => {
  const row = {
    id: 'ntf1', thread_id: 'th1', channel_id: 'ch1', post_id: 'p9', user_id: 'u1', kind: 'reply',
    payload_json: JSON.stringify({ message: 'привет' }), sound: 0, suppressed: 0, decision_json: null,
    debounce_key: 'k', created_at: 1, acted_at: 0, action: '',
  };
  const ev = mapEvent(row);
  assert.equal(ev.post_id, 'p9');
  assert.equal(ev.click.kind, 'thread');
  assert.equal(ev.click.thread_id, 'th1');
  assert.equal(ev.click.channel_id, 'ch1');
  assert.equal(ev.click.post_id, 'p9');
});

test('mapEvent: DTO post_id используется когда колонка пуста', () => {
  const dto = buildNotificationDto({ id: 'ntf2', thread_id: 'th2', channel_id: 'ch2', post_id: 'p7', message: 'текст' });
  const row = {
    id: 'ntf2', thread_id: 'th2', channel_id: 'ch2', post_id: '', user_id: 'u1', kind: 'mention',
    payload_json: JSON.stringify(dto), sound: 1, suppressed: 0, decision_json: null,
    debounce_key: 'k', created_at: 2, acted_at: 0, action: '',
  };
  const ev = mapEvent(row);
  assert.equal(ev.post_id, 'p7');
  assert.equal(ev.click.post_id, 'p7');
  assert.equal(ev.click.thread_id, 'th2');
});
