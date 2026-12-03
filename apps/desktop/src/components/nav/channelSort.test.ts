import { describe, expect, it } from 'vitest';
import {
  compareChannelsAlphabetically,
  sortChannelsAlphabetically,
} from './channelSort';
import type { ChannelLike } from './channelSort';

interface Channel extends ChannelLike { id: string }

const channels: Channel[] = [
  { id: 'b10', display_name: 'Бета 10' },
  { id: 'ya', display_name: 'Я канал' },
  { id: 'b2', display_name: 'Бета 2' },
  { id: 'a', display_name: 'Альфа' },
];

describe('channelSort', () => {
  it('sorts Russian labels alphabetically and numbers naturally without mutation', () => {
    const original = channels.map((channel) => channel.id);
    const sorted = sortChannelsAlphabetically(channels);
    expect(sorted.map((channel) => channel.id)).toEqual(['a', 'b2', 'b10', 'ya']);
    expect(channels.map((channel) => channel.id)).toEqual(original);
    expect(sorted).not.toBe(channels);
  });

  it('uses display_name before resolved and legacy labels', () => {
    const a: Channel = { id: '1', display_name: 'Альфа', resolved_display_name: 'Я', name: 'Я' };
    const b: Channel = { id: '2', display_name: 'Бета' };
    expect(compareChannelsAlphabetically(a, b)).toBeLessThan(0);
  });

  it('supports a resolver and deterministic id tie-breaks', () => {
    const tied: Channel[] = [
      { id: 'b', display_name: 'Один' },
      { id: 'a', resolved_display_name: 'Один' },
    ];
    expect(sortChannelsAlphabetically(tied).map((channel) => channel.id)).toEqual(['a', 'b']);

    const resolved = sortChannelsAlphabetically(
      [{ id: '1', display_name: 'Я' }, { id: '2', display_name: 'Б' }],
      (channel) => (channel.id === '1' ? 'А' : 'Я'),
    );
    expect(resolved.map((channel) => channel.id)).toEqual(['1', '2']);
  });
});
