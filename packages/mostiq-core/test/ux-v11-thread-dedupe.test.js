// REQ-01 UX-v11: ровно одна строка на ЛС / канальный тред, ФИО собеседника, заголовок из первого сообщения.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededDb, T0 } from './helpers.js';
import { buildInbox, listChannelThreads } from '../src/inbox.js';
import { dedupeInboxRows } from '../src/inbox-grouping.js';
import { listRepliedChannelThreads } from '../src/channel-feed.js';
import { upsertMmPost } from '../src/mm-post-upsert.js';
import { peerNameOf, peerUserIdOf, usableLabel } from '../src/thread-identity.js';
import { readSnapshotSlice } from '../src/crt-slice.js';
import { threadsFilterSql } from '../src/threads-filter.js';

// F-001/F-013: на вкладке «Избранное» победитель ЛС выбирается среди избранных тредов, а не среди всех.
test('threadsFilterSql(favorites): закреплённый старый тред ЛС не отбрасывается более новым незакреплённым', () => {
  const ctx = seededDb();
  try {
    const ins = ctx.db.prepare('INSERT INTO threads (id, channel_id, reply_count, last_post_at) VALUES (?, ?, ?, ?)');
    ins.run('t_dm_old', 'c_dm', 2, T0 + 10);
    ins.run('t_dm_new', 'c_dm', 2, T0 + 20);
    ctx.db.prepare('INSERT INTO triage_state (thread_id, pinned) VALUES (?, 1)').run('t_dm_old');
    const ids = (crtTab) => ctx.db.prepare(`SELECT t.id FROM threads t LEFT JOIN triage_state tr ON tr.thread_id = t.id WHERE t.channel_id = 'c_dm'${threadsFilterSql('threads', crtTab)}`).all().map((r) => r.id);
    assert.deepEqual(ids('favorites'), ['t_dm_old']);
    assert.deepEqual(ids('all'), ['t_dm_new']);
  } finally { ctx.close(); }
});

// F-012: ЛС дедуплицируется до пагинации — pos и курсор соответствуют выдаваемым строкам.
test('readSnapshotSlice: limit=1 — каждый ЛС ровно один раз на всех страницах, без повторов', () => {
  const ctx = seededDb();
  try {
    const mm = ctx.db.prepare('INSERT INTO mm_crt_threads (thread_id, channel_id, root_post_id, reply_count, unread, unread_replies, unread_mentions, last_post_at, activity_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const snap = ctx.db.prepare('INSERT INTO crt_page_snapshot (snapshot_id, pos, query_hash, thread_id, activity_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)');
    // [thread, channel, reply_count, unread, unread_replies, unread_mentions]
    const rows = [['x1', 'c_dm', 3, 2, 1, 0], ['x2', 'c_dm', 4, 3, 2, 1], ['x3', 'c_dm2', 1, 0, 0, 0], ['x4', 'c_dev', 1, 0, 0, 0]];
    rows.forEach(([id, ch, rc, un, ur, um], i) => {
      mm.run(id, ch, id, rc, un, ur, um, T0 + 100 - i, T0 + 100 - i);
      snap.run('s1', i + 1, 'h', id, T0 + 100 - i, T0 + 9_999_999);
    });
    const seen = [];
    let after = 0;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = readSnapshotSlice(ctx.db, 's1', after, 1);
      assert.equal(page.items.length, 1);
      seen.push(page.items[0].channel_id);
      if (page.items[0].channel_id === 'c_dm') {
        // F-101: счётчики суммируются по всем тредам ЛС в снапшоте, хотя строка одна.
        const dm = page.items[0];
        assert.equal(dm.unread, 5);
        assert.equal(dm.unread_replies, 3);
        assert.equal(dm.unread_mentions, 1);
        assert.equal(dm.reply_count, 7);
      }
      if (!page.nextCursor) break;
      after = Number(page.nextCursor.split(':')[1]);
    }
    assert.deepEqual(seen, ['c_dm', 'c_dm2', 'c_dev']);
  } finally { ctx.close(); }
});

test('dedupeInboxRows: DM схлопывается по channel_id (max last_post_at, сумма unread, needs_reply по me)', () => {
  const rows = [
    { thread_id: 'a', channel_id: 'dm1', is_dm: true, last_post_at: 10, unread_count: 1, mentions_count: 0, needs_reply: true, last_is_me: false },
    { thread_id: 'b', channel_id: 'dm1', is_dm: true, last_post_at: 30, unread_count: 2, mentions_count: 1, needs_reply: true, last_is_me: true },
    { thread_id: 'c', channel_id: 'dm1', channel_type: 'D', last_post_at: 20, unread_count: 4 },
    { thread_id: 't1', channel_id: 'ch1', channel_type: 'O', last_post_at: 5, unread_count: 1 },
  ];
  const out = dedupeInboxRows(rows, { meId: 'me' });
  assert.equal(out.length, 2);
  const dm = out.find((r) => r.channel_id === 'dm1');
  assert.equal(dm.thread_id, 'b');
  assert.equal(dm.unread_count, 7);
  assert.equal(dm.mentions_count, 1);
  assert.equal(dm.needs_reply, false);
  assert.deepEqual(dm.merged_thread_ids.sort(), ['a', 'b', 'c']);
});

test('dedupeInboxRows: канальный тред — одна запись на thread_id; разные треды одного канала не сливаются', () => {
  const rows = [
    { thread_id: 't1', channel_id: 'ch1', channel_type: 'O', last_post_at: 5 },
    { thread_id: 't1', channel_id: 'ch1', channel_type: 'O', last_post_at: 9 },
    { thread_id: 't2', channel_id: 'ch1', channel_type: 'O', last_post_at: 7 },
  ];
  const out = dedupeInboxRows(rows);
  assert.equal(out.length, 2);
  assert.equal(out.find((r) => r.thread_id === 't1').last_post_at, 9);
});

test('thread-identity: peer берётся из name без me; ФИО не бывает сырым ID или «Участник»', () => {
  assert.equal(peerUserIdOf({ name: 'u_me__u_anna' }, 'u_me'), 'u_anna');
  assert.equal(peerUserIdOf({ name: 'x', peer_user_id: 'u_pp' }, 'u_me'), 'u_pp');
  assert.equal(usableLabel('Участник'), '');
  assert.equal(usableLabel('a1b2c3d4e5f6g7h8i9j0k1l2m3'), '');
  assert.equal(usableLabel('ЛС a1b2c3d4e5f6g7h8i9j0k1l2m3'), '');
  assert.equal(usableLabel('Анна Иванова'), 'Анна Иванова');
  const ctx = seededDb();
  try {
    assert.equal(peerNameOf(ctx.db, { name: 'u_me__u_anna' }, 'u_anna'), 'Анна Иванова');
    const rawId = 'z'.repeat(26);
    assert.equal(peerNameOf(ctx.db, { name: `u_me__${rawId}` }, rawId), null);
  } finally { ctx.close(); }
});

test('buildInbox/all_threads: одна строка на ЛС с ФИО, заголовком «Личная переписка с …» и последним сообщением', () => {
  const ctx = seededDb();
  try {
    for (const [i, msg] of ['второе сообщение', 'третье сообщение'].entries()) {
      upsertMmPost(ctx.db, { id: `p_dm_${i}`, channel_id: 'c_dm', root_id: '', user_id: 'u_anna', create_at: T0 + 700_000 + i * 1000, update_at: T0 + 700_000 + i * 1000, message: msg });
    }
    const page = buildInbox(ctx.db, { tab: 'all_threads', source: 'local', limit: 100 });
    const dmRows = page.items.filter((i) => i.channel_id === 'c_dm');
    assert.equal(dmRows.length, 1);
    const dm = dmRows[0];
    assert.equal(dm.is_dm, true);
    assert.equal(dm.peer_user_id, 'u_anna');
    assert.equal(dm.peer_name, 'Анна Иванова');
    assert.equal(dm.title, 'Личная переписка с Анна Иванова');
    assert.equal(dm.preview, 'третье сообщение');
    const ids = page.items.map((i) => i.thread_id);
    assert.equal(new Set(ids).size, ids.length);
  } finally { ctx.close(); }
});

test('канальный тред: заголовок из первого сообщения, а не из последнего ответа; tab=threads только с ответами', () => {
  const ctx = seededDb();
  try {
    const page = buildInbox(ctx.db, { tab: 'threads', source: 'local', limit: 100 });
    const chThreads = page.items.filter((i) => i.channel_type === 'O');
    assert.ok(chThreads.length >= 1);
    for (const t of chThreads) assert.ok(t.reply_count > 0);
    const dev = chThreads.find((i) => i.channel_id === 'c_dev');
    assert.ok(dev.title.includes('Падает сборка'));
    assert.ok(!dev.title.includes('не помогло'));
    assert.ok(dev.first_preview.includes('Падает сборка'));
    assert.equal(dev.is_dm, false);
    assert.equal(dev.peer_name, null);
  } finally { ctx.close(); }
});

test('listChannelThreads / listRepliedChannelThreads: согласованные поля и уникальность', () => {
  const ctx = seededDb();
  try {
    const list = listChannelThreads(ctx.db, 'c_dev');
    const ids = list.items.map((i) => i.thread_id);
    assert.equal(new Set(ids).size, ids.length);
    const replied = listRepliedChannelThreads(ctx.db, 'c_dev');
    assert.ok(replied.threads.length >= 1);
    const first = replied.threads[0];
    for (const key of ['is_dm', 'peer_user_id', 'peer_name', 'author_id', 'author_name', 'channel_type', 'resolved_display_name', 'first_preview', 'preview', 'title']) {
      assert.ok(key in first, `нет поля ${key}`);
    }
    assert.ok(first.title.includes('Падает сборка'));
  } finally { ctx.close(); }
});
