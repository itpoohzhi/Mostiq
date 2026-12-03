import { describe, expect, it } from 'vitest';
import type { ChannelCategory, ChannelSummary } from '../../api';
import { buildTreeRows } from './ChannelTree';

function channel(id: string, label: string, type = 'O'): ChannelSummary {
  return { id, name: id, display_name: label, type } as ChannelSummary;
}

describe('buildTreeRows alphabetical ordering', () => {
  it('sorts category items and both remaining sections with the Russian collator', () => {
    const category = {
      id: 'favourites',
      display_name: 'Избранное',
      channel_ids: ['cat-b', 'cat-a'],
      collapsed: false,
    } as ChannelCategory;
    const channels = [
      channel('dm-b', 'Яна', 'D'),
      channel('pub-b', 'Бета'),
      channel('cat-b', 'Бал'),
      channel('cat-a', 'Архив'),
      channel('pub-a', 'Альфа'),
      channel('dm-a', 'Анна', 'G'),
    ];

    const rows = buildTreeRows(channels, [category], {});
    const orderedIds = rows.flatMap((row) => row.kind === 'channel' ? [row.channel.id] : []);
    expect(orderedIds).toEqual(['cat-a', 'cat-b', 'pub-a', 'pub-b', 'dm-a', 'dm-b']);
  });

  it('sorts without mutating the source channel array', () => {
    const channels = [channel('b', 'Бета'), channel('a', 'Альфа')];
    buildTreeRows(channels, [], {});
    expect(channels.map((item) => item.id)).toEqual(['b', 'a']);
  });
});
