import test from 'node:test';
import assert from 'node:assert/strict';
import { seededDb, T0 } from './helpers.js';
import { upsertMmPost, normalizeMmPost } from '../src/mm-post-upsert.js';
import { buildNotificationDto, dropUnclosedMarkers } from '../src/notification-dto.js';
import { emitNotification } from '../src/notifications.js';
import { buildReplyMetaIndex, extractWebhookMeta, resolvePostActor } from '../src/reply-meta.js';
import { mapPost, buildInbox } from '../src/inbox.js';
import { sendChatMessage } from '../src/chat-service.js';
import { startAsyncChatTurn, getActiveTurn } from '../src/chat-async-runner.js';
import { normalizeToastPayload, renderToastHtml } from '../../../apps/desktop/electron/toast-html.mjs';
import { resolveToastAvatarPath, fetchToastAvatarDataUrl } from '../../../apps/desktop/electron/toast-media.mjs';

test('UX-v15: фактический актор сохраняется в посте, цитате, inbox и уведомлении', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const raw = { id: 'bot-post', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 2_000_000,
    message: 'Deployment', props: { from_bot: 'true', attachments: [{ author_name: 'Deploy bot' }] } };
  const norm = normalizeMmPost(raw);
  assert.equal(JSON.parse(norm.props_json).from_bot, true);
  assert.equal(resolvePostActor(norm, 'Owner'), 'Deploy bot');
  assert.equal(resolvePostActor({ ...raw, props: { ...raw.props, override_username: 'Override' } }, 'Owner'), 'Override');
  assert.equal(resolvePostActor({ props: { from_bot: true } }, ''), 'Бот');
  assert.equal(resolvePostActor({ props: { from_bot: true } }, 'CI Bot'), 'CI Bot');
  upsertMmPost(ctx.db, raw);
  assert.equal(mapPost({ ...norm, author: 'Owner' }).author, 'Deploy bot');
  const meta = buildReplyMetaIndex([norm, { id: 'reply', props: { reply_to_post_id: raw.id } }],
    { usersById: new Map([['u_anna', { username: 'owner' }]]) });
  assert.equal(meta.get('reply').reply_to_author, 'Deploy bot');
  const event = emitNotification(ctx.db, { threadId: raw.id, channelId: raw.channel_id, postId: raw.id, userId: raw.user_id }, { now: T0 + 3_000_000 }).event;
  assert.equal(event.author_name, 'Deploy bot'); assert.equal(event.is_bot, true);
  assert.equal(event.avatar_url, '');
  const item = buildInbox(ctx.db, { tab: 'all', includeDone: true }).items.find((x) => x.thread_id === raw.id);
  assert.equal(item.author_name, 'Deploy bot'); assert.equal(item.is_bot, true);
  const dm = emitNotification(ctx.db, { threadId: 'p6', channelId: 'c_dm', postId: 'p6', userId: 'u_anna' }, { now: T0 + 4_000_000 }).event;
  assert.equal(dm.peer_name, 'Анна Иванова'); assert.equal(dm.channel_name, dm.peer_name);
});

test('F-001: человек не может подменить имя через поля вебхука', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const humanPost = { id: 'human-override', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 2_000_000,
    message: 'Обычное сообщение', props: { override_username: 'CEO', attachments: [{ author_name: 'CEO' }] } };
  assert.equal(resolvePostActor(humanPost, 'Анна Иванова'), 'Анна Иванова');
  assert.equal(extractWebhookMeta(humanPost).override_username, null);
  assert.equal(extractWebhookMeta(humanPost).is_bot, false);
  const mapped = mapPost({ ...normalizeMmPost(humanPost), author_name: 'Анна Иванова' });
  assert.equal(mapped.author, 'Анна Иванова');
  const dto = buildNotificationDto({ ...humanPost, author_name: mapped.author });
  assert.equal(dto.author_name, 'Анна Иванова');
  assert.doesNotMatch(dto.title, /CEO/);
  upsertMmPost(ctx.db, humanPost);
  const event = emitNotification(ctx.db, { threadId: humanPost.id, channelId: humanPost.channel_id,
    postId: humanPost.id, userId: humanPost.user_id }, { now: T0 + 3_000_000 }).event;
  assert.equal(event.author_name, 'Анна Иванова');
  assert.doesNotMatch(event.title, /CEO/);
});

test('F-017: бот без явного имени сохраняет display_name', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const user = { id: 'u_bob', is_bot: 1, display_name: 'CI Bot' };
  ctx.db.prepare('UPDATE users SET is_bot = ?, display_name = ? WHERE id = ?').run(user.is_bot, user.display_name, user.id);
  for (const [i, props] of [{ is_bot: true }, { from_bot: true }].entries()) {
    const post = { id: `ci-bot-${i}`, channel_id: 'c_dev', user_id: user.id, user,
      create_at: T0 + 2_000_000 + i, message: 'Deployment', props };
    assert.equal(extractWebhookMeta(post).override_username, null);
    assert.equal(resolvePostActor(post, user.display_name), 'CI Bot');
    assert.equal(mapPost({ ...normalizeMmPost(post), author_name: user.display_name }).author, 'CI Bot');
    upsertMmPost(ctx.db, post);
    const event = emitNotification(ctx.db, { threadId: post.id, channelId: post.channel_id,
      postId: post.id, userId: user.id }, { now: T0 + 3_000_000 + i }).event;
    assert.equal(event.author_name, 'CI Bot');
    assert.equal(event.is_bot, true);
  }
});

test('UX-v15: бот без безопасной иконки никогда не загружает аватар владельца', async () => {
  for (const override_icon_url of ['', 'http://unsafe.test/icon', 'https://user:pass@example.com/icon']) {
    const raw = { is_bot: true, user_id: 'owner', override_icon_url };
    assert.equal(buildNotificationDto(raw).avatar_url, '');
    assert.equal(resolveToastAvatarPath(raw), '');
    const image = await fetchToastAvatarDataUrl({ requestBinary() { assert.fail('Запрос аватара владельца'); } }, raw);
    assert.equal(image, '');
    const html = renderToastHtml(raw, '', { avatarDataUrl: 'data:image/png;base64,YQ==' });
    assert.match(html, /<svg class="toast-avatar-bot"/); assert.doesNotMatch(html, /<img /);
  }
  assert.match(resolveToastAvatarPath({ is_bot: true, user_id: 'owner', override_icon_url: 'https://example.com/icon' }), /^\/media\/proxy-icon/);
  assert.equal(resolveToastAvatarPath({ user_id: 'human' }), '/users/human/avatar');
});

test('UX-v15: default_silent не меняет тип; DM использует собеседника', () => {
  for (const [extra, reason, label] of [
    [{ kind: 'alert' }, 'alert', 'АЛЕРТ'], [{ reply_count: 0 }, 'message', 'СООБЩЕНИЕ'],
    [{ reply_count: 1 }, 'thread', 'ТРЕД'], [{ root_id: 'root' }, 'thread', 'ТРЕД'],
  ]) {
    const raw = { ...extra, decision_reason: 'default_silent' };
    const dto = buildNotificationDto(raw);
    assert.equal(dto.reason, reason);
    assert.equal(normalizeToastPayload(raw).reason_label, label);
    assert.equal(normalizeToastPayload(dto).reason_label, label);
  }
  assert.equal(normalizeToastPayload({ channel_type: 'D', peer_name: 'Анна', decision_reason: 'default_silent' }).reason_label, 'Анна');
  const dm = buildNotificationDto({ channel_type: 'D', peer_name: 'Анна', author_name: 'Я', channel_name: 'raw__ids' });
  assert.equal(dm.channel_name, 'Анна'); assert.equal(dm.peer_name, 'Анна');
  const html = renderToastHtml(dm);
  assert.match(html, /Анна/); assert.doesNotMatch(html, /#Анна|>ЛС</);
});

test('UX-v15: Slack-поля и fallback рендерятся безопасным Markdown', () => {
  const attachments = [{ pretext: '**Deploy**', title: '*Production*', text: '`success` <script>x</script>', fallback: 'Hidden fallback' }, { fallback: 'Fallback only' }];
  for (const message of ['', 'Message']) {
    const raw = { message, attachments };
    const dto = buildNotificationDto(raw);
    assert.equal(dto.attachments[0].pretext, '**Deploy**');
    for (const payload of [raw, dto]) {
      const html = renderToastHtml(payload);
      assert.match(html, /<strong>Deploy<\/strong>/); assert.match(html, /<em>Production<\/em>/);
      assert.match(html, /<code>success<\/code>/); assert.match(html, /Fallback only/);
      assert.doesNotMatch(html, /<script>|Hidden fallback/);
      assert.equal((normalizeToastPayload(payload).body.match(/Deploy/g) || []).length, 1);
    }
  }
});

test('UX-v15: усечённый threads.title не оставляет висячий Markdown', (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  for (const [i, marker] of ['**', '*', '`', '[label](', '[', '__', '~~', '_'].entries()) {
    const message = 'x'.repeat(109) + ' ' + marker + 'long text'.repeat(10);
    upsertMmPost(ctx.db, { id: `cut-${i}`, channel_id: 'c_dev', user_id: 'u_anna', message, create_at: T0 });
    const title = ctx.db.prepare('SELECT title FROM threads WHERE id = ?').get(`cut-${i}`).title;
    assert.doesNotMatch(title, /\*|`|\[|_|~~/);
  }
  assert.equal(dropUnclosedMarkers('**closed** *closed* `closed`'), '**closed** *closed* `closed`');
  assert.doesNotMatch(normalizeToastPayload({ message: '*' + 'x'.repeat(500) }).body, /\*/);
});

test('UX-v15: реальные tool-loop события SSE содержат совместимые имена и результаты', async (t) => {
  const ctx = seededDb(); t.after(ctx.close);
  const events = [];
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const result = await sendChatMessage({ db: ctx.db, llmAvailable: true,
    llmCall: async ({ step }) => step === 1 ? { tool_calls: [{ id: 'tc', name: 'search_local_posts', arguments: { query: 'сборка' } }] } : { content: 'Ответ' },
    emit: (_, event) => { events.push(event); if (event.status !== 'running') finish(); },
  }, { scopeKind: 'thread', scopeId: 'p1', text: 'Найди сборку', async: true });
  await done;
  const steps = getActiveTurn(result.session.session_id).steps;
  assert.equal(getActiveTurn(result.session.session_id).status, 'done');
  for (const type of ['tool_call', 'tool_result']) {
    const step = steps.find((s) => s.type === type);
    assert.equal(step.name, 'search_local_posts'); assert.equal(step.tool, step.name);
    assert.deepEqual(events.find((e) => e.step.type === type).step, step);
    if (type === 'tool_result') { assert.equal(step.result, step.content); assert.match(step.result, /p1/); }
  }
});

test('UX-v15: async runner нормализует legacy tool/result payload', async () => {
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const session = { session_id: 'legacy-aliases' };
  const run = startAsyncChatTurn({ emit: (_, e) => { if (e.status !== 'running') finish(); } }, {
    session, execute: async (emit) => { emit({ type: 'tool_call', id: 'tc', tool: 'lookup' }); emit({ type: 'tool_result', tool_call_id: 'tc', result: 'found' }); return { steps: 1 }; }, complete() {},
  });
  await done;
  assert.equal(run.active_turn.steps[0].name, 'lookup');
  assert.equal(run.active_turn.steps[1].tool, 'lookup');
  assert.equal(run.active_turn.steps[1].content, 'found');
});
