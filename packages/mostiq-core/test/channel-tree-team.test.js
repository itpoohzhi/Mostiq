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
});
