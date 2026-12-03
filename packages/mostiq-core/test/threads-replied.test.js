import test from 'node:test';
import assert from 'node:assert/strict';
import { seededDb, T0 } from './helpers.js';
import { MmRealtimeClient } from '../src/mm-realtime.js';
import { upsertMmPost } from '../src/mm-post-upsert.js';
import { queryRepliedThreadRows } from '../src/channel-feed.js';
import { getPostReactions } from '../src/reactions-store.js';

test('W2-C/W2-D: upsertMmPost updates last_reply_at on replies and MmRealtimeClient applies reaction WS events', async () => {
  const ctx = seededDb();
  try {
    upsertMmPost(ctx.db, {
      id: 'p_root_solo', channel_id: 'c_dev', root_id: '', user_id: 'u_anna',
      create_at: T0 + 20_000_000, update_at: T0 + 20_000_000, message: 'Solo post',
    });
    upsertMmPost(ctx.db, {
      id: 'p_root_conv', channel_id: 'c_dev', root_id: '', user_id: 'u_anna',
      create_at: T0 + 1_000_000, update_at: T0 + 1_000_000, message: 'Conv root',
    });
    upsertMmPost(ctx.db, {
      id: 'p_reply_conv', channel_id: 'c_dev', root_id: 'p_root_conv', user_id: 'u_me',
      create_at: T0 + 25_000_000, update_at: T0 + 25_000_000, message: 'Conv reply',
    });

    const rows = queryRepliedThreadRows(ctx.db, { channelId: 'c_dev' });
    assert.equal(rows.some((r) => r.id === 'p_root_solo'), false);
    const conv = rows.find((r) => r.id === 'p_root_conv');
    assert.ok(conv);
    assert.equal(conv.last_reply_at, T0 + 25_000_000);
    assert.equal(rows[0].id, 'p_root_conv');

    const sockets = [];
    class FakeWs {
      listeners = new Map();
      addEventListener(ev, fn) { this.listeners.set(ev, [...(this.listeners.get(ev) || []), fn]); }
      send() {}
      close() {}
      emit(ev, arg) { for (const fn of this.listeners.get(ev) || []) fn(arg); }
    }
    class TrackedWs extends FakeWs { constructor() { super(); sockets.push(this); } }

    const emitted = [];
    const client = new MmRealtimeClient({
      db: ctx.db,
      dataDir: ctx.dir,
      mmUrl: 'https://mm.example.test',
      mmToken: 'tok',
      WebSocketImpl: TrackedWs,
      syncFn: async () => ({ ok: true }),
      emit: (ev, payload) => emitted.push({ ev, payload }),
    });
    await client.start();
    sockets[0].emit('message', {
      data: JSON.stringify({
        event: 'reaction_added',
        seq: 1,
        data: { reaction: JSON.stringify({ user_id: 'u_anna', post_id: 'p_root_conv', emoji_name: 'rocket', create_at: T0 + 26_000_000 }) },
      }),
    });
    assert.equal(getPostReactions(ctx.db, 'p_root_conv', 'u_me').length, 1);
    assert.equal(emitted.some((e) => e.ev === 'reaction.updated' && e.payload.post_id === 'p_root_conv'), true);

    sockets[0].emit('message', {
      data: JSON.stringify({
        event: 'reaction_removed',
        seq: 2,
        data: { reaction: JSON.stringify({ user_id: 'u_anna', post_id: 'p_root_conv', emoji_name: 'rocket' }) },
      }),
    });
    assert.equal(getPostReactions(ctx.db, 'p_root_conv', 'u_me').length, 0);
    client.stop();
  } finally {
    ctx.close();
  }
});
