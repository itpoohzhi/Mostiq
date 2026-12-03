import test from 'node:test';
import assert from 'node:assert/strict';
import { isCrtEligible, computeActivityAt } from '../src/crt-eligibility.js';

test('CRT: ответы и строгое значение подписки обязательны', () => {
  for (const reply_count of [0, 1, 2]) {
    for (const is_following of [undefined, 0, 1, true, '1']) {
      for (const explicit_follow of [undefined, 0, 1, true, false, '1']) {
        for (const explicit_unfollow of [undefined, 0, false, 1, true]) {
          const input = { reply_count, is_following, explicit_follow, explicit_unfollow };
          const expected = reply_count >= 1
            && (is_following === 1 || explicit_follow === 1 || explicit_follow === true)
            && !explicit_unfollow;
          assert.equal(isCrtEligible(input), expected, JSON.stringify(input));
        }
      }
    }
  }
});

test('CRT: одиночный DM ocserv_bot не становится тредом даже при подписке', () => {
  assert.equal(isCrtEligible({ reply_count: 0, is_following: 1 }), false);
  assert.equal(isCrtEligible({ reply_count: 0, explicit_follow: true }), false);
});

test('CRT: последний ответ задаёт активность, даже если корень новее', () => {
  assert.equal(computeActivityAt({ last_reply_at: 200, create_at: 100 }), 200);
  assert.equal(computeActivityAt({ last_reply_at: 100, create_at: 200 }), 100);
});

test('CRT: без положительного времени ответа используется время корня', () => {
  for (const last_reply_at of [undefined, 0, -1]) {
    assert.equal(computeActivityAt({ last_reply_at, create_at: 200 }), 200);
  }
});
