import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  openMemoryDatabase, setMeta, getMeta,
  decideNotification, emitNotification, generateNotifications, listNotifications,
} from '../src/index.js';
import {
  buildNotificationDto, MAX_DTO_BYTES,
} from '../src/notification-dto.js';

function seedDb() {
  const db = openMemoryDatabase();
  db.prepare("INSERT INTO users(id,username,first_name,last_name,display_name,nickname) VALUES('u-me','alice','Alice','Smith','Alice Smith','ali')").run();
  db.prepare("INSERT INTO users(id,username,first_name,last_name,display_name,nickname) VALUES('u-bob','bob','Bob','Jones','Bob Jones','bobby')").run();
  setMeta(db, 'me_user_id', 'u-me');

  const insCh = db.prepare('INSERT INTO channels(id,team_id,type,name,resolved_display_name,is_alert) VALUES(?,?,?,?,?,?)');
  insCh.run('ch-eng', 'team-1', 'O', 'engineering', 'Engineering', 0);
  insCh.run('ch-dm', 'team-1', 'D', 'u-me__u-bob', 'bobby', 0);
  insCh.run('ch-alert', 'team-1', 'O', 'alerts-prod', 'Alerts Prod', 1);

  db.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES('th-1','ch-eng','p-1','u-bob','Release 2.0',1,'["u-bob"]',1000,2000,1,0,1)`).run();
  db.prepare(`INSERT INTO thread_passports(thread_id,title,title_locked,title_source,gist,pain_points_json,status,updated_at)
    VALUES('th-1','Passport: Release 2.0',1,'manual','','[]','needs_reply',2000)`).run();
  db.prepare(`INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
    VALUES(1,'p-1','th-1','ch-eng','u-bob',1000,1000,'Смотри логи в аттаче','смотри логи в аттаче','',?, ?,0,NULL)`)
    .run(JSON.stringify({ attachments: [{ name: 'trace.log' }] }), JSON.stringify(['f-1']));
  return db;
}

describe('W07 notification/v1 DTO & Notifications Engine', () => {
  it('RW-002: preserves non-empty message in body even with attachments, and formats empty message from attachments', () => {
    const withMsg = buildNotificationDto({
      id: 'n1', thread_id: 'th-1', channel_id: 'ch-eng', team_id: 'team-1',
      author_name: 'Bob', channel_name: 'Engineering',
      message: 'Посмотри скриншот бага', attachments: [{ name: 'shot.png' }], file_ids: ['f1', 'f2'],
    });
    assert.equal(withMsg.schema_version, 'notification/v1');
    assert.equal(withMsg.title, 'Bob · Engineering');
    assert.match(withMsg.body, /^Посмотри скриншот бага/);
    assert.match(withMsg.body, /Вложения: 2$/);
    assert.equal(withMsg.attachment_count, 2);

    const emptyMsgNamed = buildNotificationDto({
      id: 'n2', thread_id: 'th-1', channel_id: 'ch-eng',
      message: '   ', attachments: [{ name: 'a.pdf' }, { name: 'b.csv' }],
    });
    assert.equal(emptyMsgNamed.body, 'a.pdf, b.csv');

    const emptyMsgCount = buildNotificationDto({
      id: 'n3', thread_id: 'th-1', channel_id: 'ch-eng',
      message: '', file_ids: ['f1', 'f2', 'f3'],
    });
    assert.equal(emptyMsgCount.body, 'Вложения: 3');
  });

  it('formats title with DM peer label and uses Mostiq fallback ONLY when both author and channel are missing', () => {
    const dm = buildNotificationDto({ channel_type: 'D', author_name: 'Bob', channel_name: 'Bob', message: 'Hi' });
    assert.equal(dm.channel_name, 'Bob');
    assert.equal(dm.title, 'Bob · Bob');
    assert.equal(dm.reason, 'direct');

    const authorOnly = buildNotificationDto({ author_name: 'Bob', message: 'Hi' });
    assert.equal(authorOnly.title, 'Bob');

    const chOnly = buildNotificationDto({ channel_name: 'Engineering', message: 'Hi' });
    assert.equal(chOnly.title, 'Engineering');

    const neither = buildNotificationDto({ message: 'Hi' });
    assert.equal(neither.title, 'Mostiq');
  });

  it('truncates title (120) and body (400) surrogate-safely, strips URLs in click, and enforces <= 16 KiB byte budget', () => {
    const longAuthor = 'A'.repeat(116);
    const dto1 = buildNotificationDto({ author_name: longAuthor, channel_name: '🚀🔥🧪', message: '🚀'.repeat(405) });
    assert.equal(Array.from(dto1.title).length, 120);
    assert.equal(Array.from(dto1.body).length, 400);
    assert.equal(dto1.title.includes('\uFFFD'), false);
    assert.equal(Buffer.from(dto1.title, 'utf8').toString('utf8'), dto1.title);
    assert.equal(Buffer.from(dto1.body, 'utf8').toString('utf8'), dto1.body);

    const badClick = buildNotificationDto({ team_id: 'https://evil.test/x', channel_id: 'ch/1', thread_id: 'th-1' });
    assert.deepEqual(badClick.click, { kind: 'thread', team_id: '', channel_id: '', thread_id: 'th-1', post_id: '' });

    const hugeAttachments = Array.from({ length: 200 }, (_, i) => ({ name: `file-${i}-${'x'.repeat(120)}.bin` }));
    const dtoBig = buildNotificationDto({
      author_name: 'Bob', channel_name: 'Eng', thread_title: 'T'.repeat(200),
      message: 'M'.repeat(400), attachments: hugeAttachments,
    });
    assert.ok(Buffer.byteLength(JSON.stringify(dtoBig), 'utf8') <= MAX_DTO_BYTES);
  });

  it('sets default_silent=true for step-4 normal messages and default_silent=false for @me / alert', () => {
    const db = seedDb();
    const normal = decideNotification(db, { threadId: 'th-1', channelId: 'ch-eng', userId: 'u-bob', message: 'hello' });
    assert.equal(normal.shouldNotify, true);
    assert.equal(normal.playSound, false);
    assert.equal(normal.default_silent, true);
    assert.equal(normal.toast_silent, true);

    const mention = decideNotification(db, { threadId: 'th-1', channelId: 'ch-eng', userId: 'u-bob', message: 'ping @alice' });
    assert.equal(mention.shouldNotify, true);
    assert.equal(mention.playSound, true);
    assert.equal(mention.default_silent, false);
    assert.equal(mention.toast_silent, false);

    const alert = decideNotification(db, { threadId: 'th-1', channelId: 'ch-alert', userId: 'u-bob', message: 'CPU high' });
    assert.equal(alert.shouldNotify, true);
    assert.equal(alert.playSound, true);
    assert.equal(alert.default_silent, false);
    db.close();
  });

  it('enriches from DB, dedupes by post_id, and blocks backfill generateNotifications', () => {
    const db = seedDb();
    const first = emitNotification(db, { threadId: 'th-1', channelId: 'ch-eng', postId: 'p-1', userId: 'u-bob' }, { now: 5000 });
    assert.equal(first.suppressed, false);
    assert.equal(first.event.channel_name, 'Engineering');
    assert.equal(first.event.thread_title, 'Passport: Release 2.0');
    assert.equal(first.event.author_name, 'bobby');
    assert.equal(first.event.title, 'bobby · Engineering');
    assert.match(first.event.body, /^Смотри логи в аттаче/);
    assert.deepEqual(first.event.click, { kind: 'thread', team_id: 'team-1', channel_id: 'ch-eng', thread_id: 'th-1', post_id: 'p-1' });
    assert.equal(first.event.payload.schema_version, 'notification/v1');

    const dup = emitNotification(db, { threadId: 'th-1', channelId: 'ch-eng', postId: 'p-1', userId: 'u-bob' }, { now: 9000 });
    assert.equal(dup.suppressed, true);
    assert.equal(dup.deduped, true);
    assert.equal(dup.reason, 'deduped:post_id');
    assert.equal(listNotifications(db, { includeSuppressed: true }).length, 1);

    const bf = generateNotifications(db, { isBackfill: true });
    assert.equal(bf.events.length, 0);
    assert.equal(bf.skipped, 'backfill');
    assert.equal(getMeta(db, 'notify_seq'), null);
    db.close();
  });
});
