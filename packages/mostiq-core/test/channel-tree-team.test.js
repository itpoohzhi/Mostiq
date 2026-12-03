import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase } from '../src/db.js';
import { listChannelsWithTree } from '../src/channel-tree.js';
import { buildInbox } from '../src/inbox.js';

describe('channel-tree & inbox team_id filter (REQ-05)', () => {
  it('filters team channels + categories per team_id while preserving DMs and unfiltered calls', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('c1','t1','O','gen','Gen')").run();
    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('c2','t2','O','dev','Dev')").run();
    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('cdm','','D','dm1','Личка')").run();
    db.prepare("INSERT INTO channel_categories(id,team_id,display_name,type,sort_order,collapsed,channel_ids_json) VALUES('cat1','t1','Fav 1','favorites',0,0,'[\"c1\"]')").run();
    db.prepare("INSERT INTO channel_categories(id,team_id,display_name,type,sort_order,collapsed,channel_ids_json) VALUES('cat2','t2','Fav 2','favorites',0,0,'[\"c2\"]')").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_post_at) VALUES('th1','c1',2,1,1000)").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_post_at) VALUES('th2','c2',3,1,2000)").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_post_at) VALUES('thdm','cdm',1,1,3000)").run();

    const all = listChannelsWithTree(db, {});
    assert.equal(all.total, 3);
    const t1 = listChannelsWithTree(db, { teamId: 't1' });
    assert.deepEqual(t1.channels.map((c) => c.id).sort(), ['c1', 'cdm']);
    assert.ok(t1.categories.some((c) => c.id === 'cat1'));
    assert.ok(t1.categories.some((c) => c.id === 'cat:other:t1'));
    assert.equal(t1.categories.some((c) => c.id === 'cat2'), false);

    const inboxT1 = buildInbox(db, { tab: 'all', teamId: 't1' });
    assert.deepEqual(inboxT1.items.map((i) => i.thread_id).sort(), ['th1', 'thdm']);
    db.close();
  });

  it('paginates threads inbox at SQL level with accurate total, offset and has_more per teamId', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('c1','t1','O','gen','Gen')").run();
    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('c2','t2','O','dev','Dev')").run();
    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('cdm','','D','dm1','Личка')").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_reply_at,last_post_at) VALUES('t1a','c1',1,2,100,100)").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_reply_at,last_post_at) VALUES('t2a','c2',1,2,200,200)").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_reply_at,last_post_at) VALUES('t1b','c1',1,2,300,300)").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_reply_at,last_post_at) VALUES('t2b','c2',1,2,400,400)").run();
    db.prepare("INSERT INTO threads(id,channel_id,unread_count,reply_count,last_reply_at,last_post_at) VALUES('tdm','cdm',1,2,500,500)").run();

    const p1 = buildInbox(db, { tab: 'threads', teamId: 't1', limit: 2, offset: 0 });
    assert.equal(p1.total, 3);
    assert.equal(p1.has_more, true);
    assert.deepEqual(p1.items.map((i) => i.thread_id), ['tdm', 't1b']);

    const p2 = buildInbox(db, { tab: 'threads', teamId: 't1', limit: 2, offset: 2 });
    assert.equal(p2.total, 3);
    assert.equal(p2.has_more, false);
    assert.deepEqual(p2.items.map((i) => i.thread_id), ['t1a']);

    const filtered = buildInbox(db, { tab: 'threads', teamId: 't1', limit: 2, offset: 0, includeHidden: false });
    assert.equal(filtered.total, 3);
    assert.equal(filtered.has_more, true);
    assert.deepEqual(filtered.items.map((i) => i.thread_id), ['tdm', 't1b']);

    db.prepare("INSERT INTO mm_crt_threads(thread_id,team_id,channel_id,root_post_id,reply_count,is_following,last_reply_at,last_post_at,activity_at) VALUES('t1a','t1','c1','t1a',2,1,100,100,100)").run();
    db.prepare("INSERT INTO mm_crt_threads(thread_id,team_id,channel_id,root_post_id,reply_count,is_following,last_reply_at,last_post_at,activity_at) VALUES('t2a','t2','c2','t2a',2,1,200,200,200)").run();
    db.prepare("INSERT INTO mm_crt_threads(thread_id,team_id,channel_id,root_post_id,reply_count,is_following,last_reply_at,last_post_at,activity_at) VALUES('tdm','','cdm','tdm',2,1,500,500,500)").run();

    const crt = buildInbox(db, { tab: 'threads', teamId: 't1', limit: 1, offset: 0 });
    assert.equal(crt.crt_source, 'mm_crt_threads');
    assert.equal(crt.total, 2);
    assert.equal(crt.has_more, true);
    assert.deepEqual(crt.items.map((i) => i.thread_id), ['tdm']);

    const crtP2 = buildInbox(db, { tab: 'threads', teamId: 't1', limit: 1, offset: 1 });
    assert.equal(crtP2.total, 2);
    assert.equal(crtP2.has_more, false);
    assert.deepEqual(crtP2.items.map((i) => i.thread_id), ['t1a']);
    db.close();
  });
});
