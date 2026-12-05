import test from 'node:test';
import assert from 'node:assert/strict';
import { threadView } from '../src/inbox.js';
import { seededDb, T0 } from './helpers.js';
import { groupConsecutiveBotPosts } from '../src/inbox-grouping.js';

const BASE_TS = new Date(2026, 11, 3, 12, 0, 0).getTime();

function botPost(id, offsetMs, extra = {}) {
  return {
    id,
    channel_id: 'ch1',
    user_id: 'bot1',
    is_bot: true,
    from_webhook: true,
    override_username: 'Proxy alerts',
    message: '[FIRING] UpstreamRateLimitSpike',
    create_at: BASE_TS + offsetMs,
    ...extra,
  };
}

test('сообщения людей никогда не схлопываются (AC-18)', () => {
  const items = [
    { id: 'h1', channel_id: 'ch1', user_id: 'u1', is_bot: false, from_webhook: false, message: 'ок', create_at: BASE_TS },
    { id: 'h2', channel_id: 'ch1', user_id: 'u1', is_bot: false, from_webhook: false, message: 'ок', create_at: BASE_TS + 10_000 },
  ];
  const res = groupConsecutiveBotPosts(items);
  assert.equal(res.length, 2);
  assert.equal(res[0].collapsed_count, undefined);
});

test('подряд идущие идентичные бот-сообщения схлопываются даже при разных ts/footer_ts в attachments', () => {
  const items = [
    botPost('p1', 0, { props: { attachments: [{ title: 'Alert', ts: 100, footer_ts: 100, text: 'fail' }] } }),
    botPost('p2', 60_000, { props: { attachments: [{ title: 'Alert', ts: 200, footer_ts: 200, text: 'fail' }] } }),
    botPost('p3', 120_000, { props: { attachments: [{ title: 'Alert', ts: 300, footer_ts: 300, text: 'fail' }] } }),
  ];
  const res = groupConsecutiveBotPosts(items, { windowMs: 300_000 });
  assert.equal(res.length, 1);
  assert.equal(res[0].collapsed_count, 3);
  assert.deepEqual(res[0].collapsed_ids, ['p1', 'p2', 'p3']);
});

test('разрыв по времени > windowMs или смена календарного дня не схлопываются', () => {
  const late = botPost('p2', 301_000);
  const resWin = groupConsecutiveBotPosts([botPost('p1', 0), late], { windowMs: 300_000 });
  assert.equal(resWin.length, 2);

  const beforeMidnight = new Date(2026, 11, 3, 23, 59, 0).getTime();
  const afterMidnight = new Date(2026, 11, 4, 0, 1, 0).getTime();
  const resDay = groupConsecutiveBotPosts([
    botPost('d1', 0, { create_at: beforeMidnight }),
    botPost('d2', 0, { create_at: afterMidnight }),
  ], { windowMs: 300_000 });
  assert.equal(resDay.length, 2);
});

test('исключения: треды, реакции, pinned, edited, упоминания, файлы не схлопываются', () => {
  const cases = [
    botPost('p2', 1000, { reply_count: 1 }),
    botPost('p2', 1000, { reactions: [{ emoji_name: 'eyes' }] }),
    botPost('p2', 1000, { is_pinned: true }),
    botPost('p2', 1000, { edit_at: BASE_TS + 2000 }),
    botPost('p2', 1000, { file_ids: ['f1'] }),
    botPost('p2', 1000, { message: '@here [FIRING] UpstreamRateLimitSpike' }),
  ];
  for (const second of cases) {
    const first = botPost('p1', 0, { message: second.message });
    const res = groupConsecutiveBotPosts([first, second], { currentUser: 'alexey' });
    assert.equal(res.length, 2);
  }
});

test('enabled: false отключает схлопывание', () => {
  const items = [botPost('p1', 0), botPost('p2', 1000)];
  const res = groupConsecutiveBotPosts(items, { enabled: false });
  assert.equal(res.length, 2);
});

test('C-12: threadView схлопывает подряд идущие алерты бота и пробрасывает webhook-метаданные', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const propsJson = JSON.stringify({
    from_webhook: 'true',
    override_username: 'Proxy alerts',
    override_icon_url: 'https://grafana.example.com/icon.png',
    attachments: [{ title: '[FIRING] Alert', color: '#dc2626', text: 'CPU > 90%' }],
  });
  const ins = ctx.db.prepare(
    'INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,type,props_json,file_ids_json,is_burst,burst_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,NULL)',
  );
  ins.run(9001, 'b1', 'p1', 'ch_alerts', 'u_bot', T0 + 10_000, T0 + 10_000, '', '', propsJson, '[]');
  ins.run(9002, 'b2', 'p1', 'ch_alerts', 'u_bot', T0 + 20_000, T0 + 20_000, '', '', propsJson, '[]');
  ctx.db.prepare('INSERT OR IGNORE INTO users(id,username,first_name,last_name,display_name,nickname) VALUES(?,?,?,?,?,?)').run('u_bot', 'proxy_alerts', '', '', 'Proxy alerts', '');
  ctx.db.prepare('INSERT OR IGNORE INTO channels(id,team_id,type,name,resolved_display_name) VALUES(?,?,?,?,?)').run('ch_alerts', 't1', 'O', 'alerts', 'Alerts');
  const view = threadView(ctx.db, 'p1', { now: T0 + 30_000 });
  const collapsed = view.items.find((it) => it.post?.id === 'b1');
  assert.ok(collapsed, 'первый пост бота присутствует');
  assert.equal(collapsed.post.collapsed_count, 2);
  assert.equal(collapsed.post.webhook?.override_username, 'Proxy alerts');
  assert.equal(view.items.some((it) => it.post?.id === 'b2'), false);
});
