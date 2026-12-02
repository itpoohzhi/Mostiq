// Тесты W05: изоляция answered_at в triage, 409 REVISION_CONFLICT и keyset-запросы inbox-query.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase } from '../src/db.js';
import { migrateBatch2 } from '../src/migrations-batch2.js';
import { getTriage, setTriage } from '../src/triage.js';
import {
  buildConsistentReplyDtoFields,
  queryAllKeyset,
  queryMentionsKeyset,
  queryNeedsReplyRows,
  queryPinnedKeyset,
} from '../src/inbox-query.js';
import { extractPostMentions, recomputeThreadReplyState } from '../src/reply-state-projector.js';

const T0 = 1_700_000_000_000;

function seedDb(t) {
  const db = openMemoryDatabase();
  migrateBatch2(db, { now: T0 });
  t.after(() => db.close());
  db.prepare("INSERT INTO users(id,username) VALUES('u_me','alice'),('u_bob','bob')").run();
  db.prepare("INSERT INTO channels(id,type,name,resolved_display_name) VALUES('c_dm','D','u_me__u_bob','Bob'),('c_grp','O','dev','Dev')").run();
  return db;
}

function addThread(db, id, channelId, lastAt = T0) {
  db.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES(?,?,?,?, 'Тема', 1, '[]', ?, ?, 0, 0, 1)`).run(id, channelId, id, 'u_bob', T0, lastAt);
}

function addPost(db, id, threadId, channelId, userId, createAt, message, props = {}, type = '') {
  db.prepare(`INSERT INTO posts(id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,'[]',0,NULL)`)
    .run(id, threadId, channelId, userId, createAt, createAt, message, message.toLowerCase(), type, JSON.stringify(props));
}

test('triage: pin/unpin/snooze/unsnooze/done не меняют answered_at, 409 REVISION_CONFLICT и делегирование answer/reopen', (t) => {
  const db = seedDb(t);
  addThread(db, 't_tr', 'c_dm', T0 + 200);
  addPost(db, 'p1', 't_tr', 'c_dm', 'u_bob', T0, 'Вопрос');
  addPost(db, 'p2', 't_tr', 'c_dm', 'u_me', T0 + 100, 'Ответ');
  recomputeThreadReplyState(db, 't_tr', { meId: 'u_me', meUsername: 'alice', now: T0 + 150 });

  const before = getTriage(db, 't_tr');
  assert.equal(before.answered_at, T0 + 100);
  assert.equal(before.reply_revision, 1);

  for (const patch of [
    { action: 'pin' },
    { action: 'unpin' },
    { action: 'snooze', snooze_until: T0 + 5000 },
    { action: 'unsnooze' },
    { action: 'done' },
    { action: 'archived' },
    { action: 'no_reply_needed' },
  ]) {
    const res = setTriage(db, 't_tr', patch, { now: T0 + 300 });
    assert.equal(res.answered_at, T0 + 100);
    assert.equal(res.reply_revision, 1);
  }

  assert.throws(
    () => setTriage(db, 't_tr', { action: 'pin', expected_revision: 99 }, { now: T0 + 400 }),
    (err) => err.status === 409 && err.code === 'REVISION_CONFLICT',
  );
  assert.throws(
    () => setTriage(db, 't_tr', { action: 'reopen', expectedRevision: 99 }, { now: T0 + 400 }),
    (err) => err.status === 409 && err.code === 'REVISION_CONFLICT',
  );

  const reopened = setTriage(db, 't_tr', { action: 'reopen', expected_revision: 1 }, { now: T0 + 500 });
  assert.equal(reopened.status, 'inbox');
  assert.equal(reopened.manual_reopen, 1);
  assert.equal(reopened.revision, 2);

  const answered = setTriage(db, 't_tr', { action: 'answered', expectedRevision: 2 }, { now: T0 + 600 });
  assert.equal(answered.status, 'answered');
  assert.equal(answered.manual_reopen, 0);
  assert.equal(answered.answered_at, T0 + 600);
  assert.equal(answered.revision, 3);
});

test('inbox-query: buildConsistentReplyDtoFields гарантирует отсутствие needs_reply при needsReply=false', () => {
  const legacyAnswered = buildConsistentReplyDtoFields(
    { needsReply: false, answered_at: T0 + 100 },
    { status: 'inbox' },
    { status: 'needs_reply' },
  );
  assert.equal(legacyAnswered.status, 'answered');
  assert.equal(legacyAnswered.triage_status, 'answered');
  assert.equal(legacyAnswered.needs_reply, false);

  const legacyLastMe = buildConsistentReplyDtoFields(
    { needsReply: false, answered_at: 0 },
    { status: 'needs_reply' },
    { status: 'legacy_auto' },
    { lastIsMe: true },
  );
  assert.equal(legacyLastMe.status, 'answered');
  assert.equal(legacyLastMe.triage_status, 'answered');

  const legacyNew = buildConsistentReplyDtoFields(
    { needsReply: false, answered_at: 0 },
    { status: 'inbox' },
    { status: 'needs_reply' },
    { lastIsMe: false },
  );
  assert.equal(legacyNew.status, 'new');
  assert.equal(legacyNew.triage_status, 'new');

  for (const explicit of ['done', 'archived', 'snoozed', 'no_reply_needed']) {
    const dto = buildConsistentReplyDtoFields(
      { needsReply: false, answered_at: T0 },
      { status: explicit },
      { status: 'needs_reply' },
    );
    assert.equal(dto.triage_status, explicit);
    assert.notEqual(dto.status, 'needs_reply');
  }
});

test('inbox-query: keyset pagination для needs_reply, pinned, mentions и all без пропусков и дублей', (t) => {
  const db = seedDb(t);
  for (let i = 1; i <= 5; i += 1) {
    const id = `tk_${i}`;
    const ts = T0 + (i <= 2 ? 1000 : i * 1000);
    addThread(db, id, 'c_dm', ts);
    addPost(db, `pk_${i}`, id, 'c_dm', 'u_bob', ts, `Привет @alice #${i}`);
    extractPostMentions(db, { id: `pk_${i}`, thread_id: id, channel_id: 'c_dm', user_id: 'u_bob', create_at: ts, message: `Привет @alice #${i}` }, 'u_me', 'alice');
    if (i % 2 === 1) setTriage(db, id, { action: 'pin' }, { now: ts });
  }
  addThread(db, 'tk_imp', 'c_grp', T0 + 9000);
  addPost(db, 'pk_imp', 'tk_imp', 'c_grp', 'u_bob', T0 + 9000, 'Обычный пост');
  db.prepare("INSERT INTO thread_passports(thread_id,status,title_source) VALUES('tk_imp','needs_reply','import')").run();

  const collectPages = (fetchPage) => {
    const seen = [];
    let cursor = null;
    for (;;) {
      const page = fetchPage(cursor);
      if (!page.length) break;
      seen.push(...page);
      const last = page[page.length - 1];
      cursor = last;
      if (page.length < 2) break;
    }
    return seen.map((r) => r.id);
  };

  const nrIds = collectPages((c) => queryNeedsReplyRows(db, {
    meId: 'u_me', meUsername: 'alice', afterActivity: c ? c.activity_at : null, afterId: c ? c.id : '', limit: 2,
  }));
  assert.deepEqual(nrIds, ['tk_5', 'tk_4', 'tk_3', 'tk_2', 'tk_1']);
  assert.ok(!nrIds.includes('tk_imp'));

  const pinIds = collectPages((c) => queryPinnedKeyset(db, {
    afterLastPostAt: c ? c.last_post_at : null, afterId: c ? c.id : '', limit: 2,
  }));
  assert.deepEqual(pinIds, ['tk_5', 'tk_3', 'tk_1']);

  const mentIds = collectPages((c) => queryMentionsKeyset(db, {
    meId: 'u_me', meUsername: 'alice', afterLastPostAt: c ? c.last_post_at : null, afterId: c ? c.id : '', limit: 2,
  }));
  assert.deepEqual(mentIds, ['tk_5', 'tk_4', 'tk_3', 'tk_2', 'tk_1']);

  const allIds = collectPages((c) => queryAllKeyset(db, {
    afterLastPostAt: c ? c.last_post_at : null, afterId: c ? c.id : '', limit: 2,
  }));
  assert.deepEqual(allIds, ['tk_imp', 'tk_5', 'tk_4', 'tk_3', 'tk_2', 'tk_1']);
});
