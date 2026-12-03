import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReactionDialogOptions, createReactionIpcHandler, registerReactionIpc } from '../ipc-reactions.mjs';

test('W1-R: ipc-reactions prompts per action (0 cache), validates input, enforces 5/s and signs HMAC', async () => {
  let confirmCalls = 0;
  const calls = [];
  const handler = createReactionIpcHandler({
    getSecret: () => 'ipc-secret-1',
    now: () => 10_000,
    showConfirm: async (opts) => {
      confirmCalls += 1;
      assert.equal(opts.checkboxLabel, undefined);
      return confirmCalls === 1;
    },
    callCore: async (method, path, body, headers) => {
      calls.push({ method, path, body, headers });
      if (path.endsWith('/prepare')) {
        return {
          ok: true,
          data: {
            confirm_token: `tok-${calls.length}`,
            channel_id: 'ch1',
            root_id: '',
            channel_name: 'dev',
            emoji_name: body.emoji_name,
            post_excerpt: 'Hello world',
            text_sha256: 'abc123',
          },
        };
      }
      return { ok: true, data: { ok: true, reactions: [{ emoji_name: '+1', count: 1, me: true }] } };
    },
  });

  const opts = buildReactionDialogOptions({ action: 'add', emojiName: '+1', preview: { channel_name: 'dev', post_excerpt: 'hi' } });
  assert.equal(opts.cancelId, 0);
  assert.equal(opts.buttons[0], 'Отмена');

  const bad = await handler({ postId: '../bad', emojiName: 'ok', action: 'add' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'INVALID_REACTION_PAYLOAD');

  const ok = await handler({ postId: 'p1', emojiName: '+1', action: 'add' });
  assert.equal(ok.ok, true);
  assert.equal(confirmCalls, 1);
  assert.equal(calls.length, 2);
  assert.ok(calls[1].headers['x-mostiq-send-consent']);

  const cancelled = await handler({ postId: 'p1', emojiName: '+1', action: 'remove' });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
  assert.equal(confirmCalls, 2);

  await handler({ postId: 'p1', emojiName: 'fire', action: 'add' });
  await handler({ postId: 'p1', emojiName: 'eyes', action: 'add' });
  await handler({ postId: 'p1', emojiName: 'rocket', action: 'add' });
  const throttled = await handler({ postId: 'p1', emojiName: 'heart', action: 'add' });
  assert.equal(throttled.ok, false);
  assert.equal(throttled.code, 'RATE_LIMITED');
});

test('F-008/F-101: registerReactionIpc требует isTrustedSender fail-closed и отклоняет недоверенного отправителя', async () => {
  assert.throws(
    () => registerReactionIpc({ handle: () => {} }, { callCore: async () => ({ ok: true }), getSecret: () => 'sec', showConfirm: async () => false }),
    TypeError,
  );
  const handlers = new Map();
  registerReactionIpc(
    { handle: (ch, fn) => handlers.set(ch, fn) },
    { callCore: async () => ({ ok: true }), getSecret: () => 'sec', showConfirm: async () => false, isTrustedSender: (ev) => Boolean(ev?.trusted) },
  );
  await assert.rejects(() => handlers.get('mm:reaction')({ trusted: false }, { postId: 'p1', emojiName: '+1', action: 'add' }), /Недоверенный/);
});
