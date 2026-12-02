// Тесты REQ-01: чистый предикат computeReplyStateV2, reply-state-projector и защита ревизий.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase } from '../src/db.js';
import { migrateBatch2 } from '../src/migrations-batch2.js';
import { setTriage } from '../src/triage.js';
import {
  compareEventKey,
  computeReplyStateV2,
  evaluateNeedsReply,
  queryNeedsReplyCandidates,
  resolveExplicitStatus,
} from '../src/reply-policy.js';
import {
  applyManualReplyAction,
  extractPostMentions,
  recomputeThreadReplyState,
} from '../src/reply-state-projector.js';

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

test('computeReplyStateV2: dmThanks=false и grpAfterMe=false после своего ответа M', () => {
  const dmThanks = computeReplyStateV2({
    meId: 'u_me', meUsername: 'alice', isDm: true,
    myLastKey: { create_at: T0 + 100, post_id: 'p_me' },
    dmKey: { create_at: T0 + 200, post_id: 'p_thanks' },
  });
  assert.equal(dmThanks.needsReply, false);
  assert.equal(dmThanks.code, 'replied_or_none');

  const grpAfterMe = computeReplyStateV2({
    meId: 'u_me', meUsername: 'alice', isDm: false,
    myLastKey: { create_at: T0 + 100, post_id: 'p_me' },
    dmKey: null,
  });
  assert.equal(grpAfterMe.needsReply, false);
  assert.equal(grpAfterMe.code, 'replied_or_none');
});

test('computeReplyStateV2: mentionAfterMe=true и tieSameMs=true по post_id', () => {
  const mentionAfterMe = computeReplyStateV2({
    meId: 'u_me', meUsername: 'alice', isDm: false,
    myLastKey: { create_at: T0 + 100, post_id: 'p_me' },
    mentionKey: { create_at: T0 + 200, post_id: 'p_ping' },
  });
  assert.equal(mentionAfterMe.needsReply, true);
  assert.equal(mentionAfterMe.code, 'mention');

  assert.equal(compareEventKey({ create_at: T0, post_id: 'p_b' }, { create_at: T0, post_id: 'p_a' }), 1);
  const tieSameMs = computeReplyStateV2({
    meId: 'u_me', meUsername: 'alice', isDm: false,
    myLastKey: { create_at: T0, post_id: 'p_1' },
    mentionKey: { create_at: T0, post_id: 'p_2' },
  });
  assert.equal(tieSameMs.needsReply, true);
  assert.equal(tieSameMs.code, 'mention');

  const tieBeforeMe = computeReplyStateV2({
    meId: 'u_me', meUsername: 'alice', isDm: false,
    myLastKey: { create_at: T0, post_id: 'p_2' },
    mentionKey: { create_at: T0, post_id: 'p_1' },
  });
  assert.equal(tieBeforeMe.needsReply, false);
});

test('computeReplyStateV2: identityUnknownFailClosed=false и legacyAutoNotManual=true', () => {
  const unknown = computeReplyStateV2({ meId: '', meUnknown: true, isDm: true, dmKey: { create_at: T0, post_id: 'p1' } });
  assert.equal(unknown.needsReply, false);
  assert.equal(unknown.code, 'identity_unknown');

  const legacyAuto = computeReplyStateV2({
    meId: 'u_me', isDm: false,
    passportStatus: 'manual_needs_reply', manualSource: 'legacy_auto',
  });
  assert.equal(legacyAuto.needsReply, false);
  assert.notEqual(legacyAuto.code, 'manual');

  const imported = computeReplyStateV2({
    meId: 'u_me', isDm: false,
    passportStatus: 'manual_needs_reply', manualSource: 'import',
  });
  assert.equal(imported.needsReply, false);
  assert.equal(resolveExplicitStatus({ passport: { status: 'legacy_auto' } }), 'inbox');
});

test('projector: manualReopen=true, answerClosesReopen=true, expectedRevision409=true', (t) => {
  const db = seedDb(t);
  addThread(db, 't1', 'c_grp', T0 + 100);
  addPost(db, 'p1', 't1', 'c_grp', 'u_bob', T0, 'Привет');
  addPost(db, 'p2', 't1', 'c_grp', 'u_me', T0 + 100, 'Ответил');

  const s1 = recomputeThreadReplyState(db, 't1', { meId: 'u_me', meUsername: 'alice', now: T0 + 100 });
  assert.equal(s1.needsReply, false);
  assert.equal(s1.revision, 1);

  const reopened = applyManualReplyAction(db, 't1', 'reopen', { now: T0 + 200, expectedRevision: 1 });
  assert.equal(reopened.needs_reply, 1);
  assert.equal(reopened.manual_reopen, 1);
  assert.equal(reopened.revision, 2);
  assert.equal(reopened.answered_at, T0 + 100);

  const s2 = recomputeThreadReplyState(db, 't1', { meId: 'u_me', meUsername: 'alice', now: T0 + 250 });
  assert.equal(s2.needsReply, true);
  assert.equal(s2.code, 'manual');
  assert.equal(s2.revision, 3);

  assert.throws(
    () => applyManualReplyAction(db, 't1', 'answer', { now: T0 + 300, expectedRevision: 1 }),
    (err) => err.status === 409 && err.code === 'REVISION_CONFLICT',
  );

  const answered = applyManualReplyAction(db, 't1', 'answer', { now: T0 + 300, expectedRevision: 3 });
  assert.equal(answered.needs_reply, 0);
  assert.equal(answered.manual_reopen, 0);
  assert.equal(answered.answered_at, T0 + 300);

  const s3 = recomputeThreadReplyState(db, 't1', { meId: 'u_me', meUsername: 'alice', now: T0 + 310 });
  assert.equal(s3.needsReply, false);
  const auditCount = db.prepare('SELECT COUNT(*) AS cnt FROM reply_state_audit WHERE thread_id = ?').get('t1').cnt;
  assert.equal(auditCount, 2);
});

test('projector: pinSnoozeDoesNotMutateAnsweredAt=true и extractPostMentions при edit/delete', (t) => {
  const db = seedDb(t);
  addThread(db, 't_dm', 'c_dm', T0 + 200);
  addPost(db, 'p1', 't_dm', 'c_dm', 'u_bob', T0, 'Вопрос');
  addPost(db, 'p2', 't_dm', 'c_dm', 'u_me', T0 + 100, 'Ответ');
  addPost(db, 'p3', 't_dm', 'c_dm', 'u_bob', T0 + 200, 'Спасибо!');

  const init = recomputeThreadReplyState(db, 't_dm', { meId: 'u_me', meUsername: 'alice', now: T0 + 200 });
  assert.equal(init.needsReply, false);
  assert.equal(init.answered_at, T0 + 100);

  setTriage(db, 't_dm', { action: 'pin' }, { now: T0 + 500 });
  setTriage(db, 't_dm', { action: 'snooze', snooze_until: T0 + 9000 }, { now: T0 + 600 });
  const afterPinSnooze = db.prepare('SELECT answered_at FROM thread_reply_state WHERE thread_id = ?').get('t_dm');
  assert.equal(afterPinSnooze.answered_at, T0 + 100);

  // Новый пост с structured @me после M триггерит needsReply, а при удалении mention — снимается
  addPost(db, 'p4', 't_dm', 'c_dm', 'u_bob', T0 + 300, 'Глянь', { mentions: ['u_me'] });
  const ext = extractPostMentions(db, { id: 'p4', thread_id: 't_dm', channel_id: 'c_dm', user_id: 'u_bob', create_at: T0 + 300, message: 'Глянь', props_json: JSON.stringify({ mentions: ['u_me'] }) }, 'u_me', 'alice');
  assert.equal(ext.inserted, true);
  assert.equal(ext.source, 'structured');

  const ev = evaluateNeedsReply(db, { id: 't_dm', channel_id: 'c_dm', last_post_at: T0 + 300 }, { id: 'c_dm', type: 'D' }, { meId: 'u_me', meUsername: 'alice', now: T0 + 350 });
  assert.equal(ev.needsReply, true);
  assert.equal(ev.code, 'mention');
  assert.ok(queryNeedsReplyCandidates(db, 'u_me', 'alice', 50).some((r) => r.id === 't_dm'));

  db.prepare("UPDATE posts SET type = 'system_post_deleted' WHERE id = 'p4'").run();
  const delExt = extractPostMentions(db, { id: 'p4', type: 'system_post_deleted' }, 'u_me', 'alice');
  assert.equal(delExt.deleted, true);
  const evAfterDel = evaluateNeedsReply(db, { id: 't_dm', channel_id: 'c_dm', last_post_at: T0 + 300 }, { id: 'c_dm', type: 'D' }, { meId: 'u_me', meUsername: 'alice', now: T0 + 360 });
  assert.equal(evAfterDel.needsReply, false);
});
