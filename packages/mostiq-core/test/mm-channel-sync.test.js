import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchTeamChannelsPaged, splitChannels, pickPreloadChannels } from '../src/mm-channel-sync.js';

const ids = (channels) => channels.map((channel) => channel.id);

test('fetchTeamChannelsPaged deduplicates and stops when a page adds no IDs', async () => {
  const paths = [];
  let assertions = 0;
  const pages = [
    [{ id: 'a' }, { id: 'b' }],
    [{ id: 'a' }, { id: 'b' }],
  ];
  const result = await fetchTeamChannelsPaged(async (path) => {
    paths.push(path);
    return pages[paths.length - 1];
  }, 'team-1', {
    perPage: 2,
    maxPages: 5,
    assertActive: () => { assertions += 1; },
  });

  assert.equal(assertions, 2);
  assert.deepEqual(ids(result.channels), ['a', 'b']);
  assert.equal(result.truncated, false);
  assert.equal(paths[0], '/api/v4/users/me/teams/team-1/channels?page=0&per_page=2');
  assert.equal(paths[1], '/api/v4/users/me/teams/team-1/channels?page=1&per_page=2');
});

test('fetchTeamChannelsPaged stops on a short page', async () => {
  let calls = 0;
  const result = await fetchTeamChannelsPaged(async () => {
    calls += 1;
    return [{ id: 'only' }];
  }, 'team-1', { perPage: 2 });

  assert.equal(calls, 1);
  assert.deepEqual(ids(result.channels), ['only']);
  assert.equal(result.truncated, false);
});

test('fetchTeamChannelsPaged marks a full final page with new IDs as truncated', async () => {
  let page = 0;
  const result = await fetchTeamChannelsPaged(async () => {
    page += 1;
    return [{ id: `ch-${page}` }];
  }, 'team-1', { perPage: 1, maxPages: 2 });

  assert.equal(page, 2);
  assert.deepEqual(ids(result.channels), ['ch-1', 'ch-2']);
  assert.equal(result.truncated, true);
});

test('splitChannels and pickPreloadChannels retain direct channels after regular channels', () => {
  const channels = [
    { id: 'dm', type: 'D' },
    { id: 'open', type: 'O' },
    { id: 'group', type: 'G' },
    { id: 'private', type: 'P' },
  ];
  const split = splitChannels(channels);

  assert.deepEqual(ids(split.regular), ['open', 'private']);
  assert.deepEqual(ids(split.direct), ['dm', 'group']);
  assert.deepEqual(ids(pickPreloadChannels(channels, 3)), ['open', 'private', 'dm']);
  assert.deepEqual(pickPreloadChannels(channels, 0), []);
});

test('pickPreloadChannels reserves slots for direct channels sorted by last_post_at DESC even with >=10 regular channels', () => {
  const regular = Array.from({ length: 12 }, (_, i) => ({
    id: `reg-${i + 1}`,
    type: i % 2 === 0 ? 'O' : 'P',
    last_post_at: 1000 + i,
  }));
  const direct = [
    { id: 'dm-old', type: 'D', last_post_at: 500 },
    { id: 'dm-new', type: 'D', last_post_at: 9000 },
    { id: 'gm-mid', type: 'G', last_post_at: 5000 },
  ];
  const picked = pickPreloadChannels([...regular, ...direct], 10);
  assert.equal(picked.length, 10);
  assert.deepEqual(ids(picked.filter((c) => c.type === 'D' || c.type === 'G')), ['dm-new', 'gm-mid', 'dm-old']);
});
