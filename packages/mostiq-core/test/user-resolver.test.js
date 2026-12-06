import test from 'node:test';
import assert from 'node:assert/strict';
import { createUserResolver } from '../src/user-resolver.js';

test('дедуп, батчи по 100 и negative-cache для отсутствующих ID', async () => {
  const calls = [];
  let clock = 1_000_000;
  const resolver = createUserResolver({
    now: () => clock,
    coalesceMs: 5,
    batchSize: 100,
    negativeTtlMs: 300_000,
    postUsersByIds: async (ids) => {
      calls.push([...ids]);
      return ids
        .filter((id) => id !== 'missing')
        .map((id) => ({ id, username: `u_${id}`, first_name: 'Имя', last_name: id }));
    },
  });

  const ids = Array.from({ length: 150 }, (_, i) => `id${i}`);
  ids.push('missing', 'id0', 'missing');
  const map = await resolver.resolveMany(ids);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].length, 100);
  assert.equal(calls[1].length, 51);
  assert.equal(map.size, 150);
  assert.equal(map.has('missing'), false);

  // Повторный вызов в пределах TTL не должен дергать API
  await resolver.resolveMany(['id0', 'missing']);
  assert.equal(calls.length, 2);

  // После истечения negativeTtlMs 'missing' перепроверяется
  clock += 300_001;
  await resolver.resolveMany(['missing']);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], ['missing']);
});

test('коалесинг параллельных вызовов в один батч', async () => {
  const calls = [];
  const resolver = createUserResolver({
    coalesceMs: 15,
    postUsersByIds: async (ids) => {
      calls.push([...ids]);
      return ids.map((id) => ({ id, username: id }));
    },
  });

  const [a, b] = await Promise.all([
    resolver.resolveMany(['u1', 'u2']),
    resolver.resolveMany(['u2', 'u3']),
  ]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].sort(), ['u1', 'u2', 'u3']);
  assert.equal(a.get('u2').username, 'u2');
  assert.equal(b.get('u3').username, 'u3');
});

test('ошибка 5xx не попадает в negative-cache', async () => {
  let attempt = 0;
  const resolver = createUserResolver({
    coalesceMs: 1,
    postUsersByIds: async (ids) => {
      attempt += 1;
      if (attempt === 1) {
        const err = new Error('Server Error');
        err.status = 502;
        throw err;
      }
      return ids.map((id) => ({ id, username: 'recovered' }));
    },
  });

  const first = await resolver.resolveMany(['u1']);
  assert.equal(first.size, 0);
  const second = await resolver.resolveMany(['u1']);
  assert.equal(second.get('u1').username, 'recovered');
  assert.equal(attempt, 2);
});
