import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMemoryDatabase } from '../src/db.js';
import { threadView } from '../src/inbox.js';
import { hydrateThreadViewUsers } from '../src/mm-user-hydrate.js';

describe('hydrateThreadViewUsers', () => {
  it('hydrates missing users from view.items, collapsed_items, and reply_to_author', async (t) => {
    const db = openMemoryDatabase();
    const dataDir = mkdtempSync(join(tmpdir(), 'mostiq-hydrate-'));
    writeFileSync(join(dataDir, 'mm-session-token'), 'test-token', 'utf8');
    t.after(() => {
      db.close();
      rmSync(dataDir, { recursive: true, force: true });
    });

    db.prepare("INSERT INTO channels(id,team_id,type,name,display_name) VALUES('ch1','t1','O','gigaeye','GigaEye')").run();
    db.prepare(
      "INSERT INTO threads(id,channel_id,author_id,unread_count,reply_count,last_post_at) VALUES('p1','ch1','u1',0,3,4000)",
    ).run();

    const insertPost = db.prepare(
      'INSERT INTO posts(id,channel_id,thread_id,user_id,create_at,update_at,message,raw_json) VALUES(?,?,?,?,?,?,?,?)',
    );
    insertPost.run('p1', 'ch1', 'p1', 'u1', 1000, 1000, 'Root message', '{}');
    insertPost.run('p2', 'ch1', 'p1', 'u2', 2000, 2000, 'Burst 1', JSON.stringify({ root_id: 'p1', parent_id: 'p1' }));
    insertPost.run('p3', 'ch1', 'p1', 'u2', 2100, 2100, 'Burst 2', JSON.stringify({ root_id: 'p1', parent_id: 'p1' }));
    insertPost.run('p4', 'ch1', 'p1', 'u3', 4000, 4000, 'Reply to root', JSON.stringify({ root_id: 'p1', parent_id: 'p1' }));

    const unwrapPosts = (items) =>
      items.flatMap((x) => (x.post ? [x.post] : Array.isArray(x.posts) ? x.posts : x.user_id ? [x] : []));
    const before = threadView(db, 'p1');
    const postsBefore = unwrapPosts(before.items);
    assert.equal(postsBefore.length, 4);
    assert.equal(postsBefore[0].author, '');
    assert.equal(postsBefore[3].reply_to_author, '');

    let requestedIds = [];
    const fetchImpl = async (url, init) => {
      assert.match(String(url), /\/api\/v4\/users\/ids$/);
      requestedIds = JSON.parse(String(init.body));
      return {
        ok: true,
        status: 200,
        async json() {
          return [
            { id: 'u1', username: 'u1', first_name: 'Бат-насн', last_name: 'Ботаев', is_bot: 0 },
            { id: 'u2', username: 'u2', first_name: 'Алексей', last_name: 'Чекушкин', is_bot: 0 },
            { id: 'u3', username: 'u3', first_name: 'Иван', last_name: 'Петров', is_bot: 0 },
          ];
        },
      };
    };

    const hydratedCount = await hydrateThreadViewUsers(db, { dataDir, fetchImpl }, before);
    assert.equal(hydratedCount, 3);
    assert.deepEqual(requestedIds.sort(), ['u1', 'u2', 'u3']);

    const after = threadView(db, 'p1');
    const postsAfter = unwrapPosts(after.items);
    assert.equal(postsAfter[0].author, 'Бат-насн Ботаев');
    assert.equal(postsAfter[1].author, 'Алексей Чекушкин');
    assert.equal(postsAfter[2].author, 'Алексей Чекушкин');
    assert.equal(postsAfter[3].author, 'Иван Петров');
    assert.equal(postsAfter[3].reply_to_author, 'Бат-насн Ботаев');

    const burstHydrated = await hydrateThreadViewUsers(
      db,
      {
        dataDir,
        fetchImpl: async (_url, init) => {
          const ids = JSON.parse(String(init.body));
          assert.deepEqual(ids, ['u4']);
          return {
            ok: true,
            status: 200,
            async json() {
              return [{ id: 'u4', username: 'u4', first_name: 'Сергей', last_name: 'Волков', is_bot: 0 }];
            },
          };
        },
      },
      {
        items: [
          {
            type: 'burst',
            posts: [{ id: 'p10', user_id: 'u1', author: 'Бат-насн Ботаев' }],
            collapsed_items: [{ id: 'p11', user_id: 'u4', author: '' }],
          },
        ],
      },
    );
    assert.equal(burstHydrated, 1);
  });
});
