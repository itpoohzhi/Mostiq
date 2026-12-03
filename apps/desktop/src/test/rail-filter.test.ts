import { describe, expect, it } from 'vitest';
import { filterChannelTree, filterThreadsList } from '../lib/railFilter';

describe('railFilter (REQ-03)', () => {
  it('filters channel categories cleanly with ё->е normalization and derived expansion', () => {
    const channels = [
      { id: 'c1', type: 'O', name: 'devops_support', display_name: 'DevOps Support', threads_count: 3, unread_count: 1 },
      { id: 'c2', type: 'P', name: 'release_notes', display_name: 'Чёрный ящик', threads_count: 2, unread_count: 0 },
    ];
    const cats = [
      { id: 'cat1', display_name: 'Избранное', type: 'favorites', sort_order: 0, collapsed: true, channel_ids: ['c1', 'c2'] },
    ];
    const empty = filterChannelTree(channels, cats, '');
    expect(empty.channels).toHaveLength(2);
    expect(empty.derivedExpandedIds.size).toBe(0);

    const hit = filterChannelTree(channels, cats, 'черный ящик');
    expect(hit.channels.map((c) => c.id)).toEqual(['c2']);
    expect(hit.categories[0].channel_ids).toEqual(['c2']);
    expect(hit.derivedExpandedIds.has('cat1')).toBe(true);

    const catHit = filterChannelTree(channels, cats, 'избранное');
    expect(catHit.categories.map((c) => c.id)).toEqual(['cat1']);
    expect(catHit.categories[0].channel_ids).toEqual(['c1', 'c2']);
    expect(catHit.channels.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(catHit.derivedExpandedIds.has('cat1')).toBe(true);
  });

  it('filters threads list by title, preview, channel or id', () => {
    const threads = [
      { id: 'th-1', title: 'Падение PgBouncer', channel_name: 'devops_support', preview: 'OOMKilled' },
      { id: 'th-2', title: 'Релиз клиенту', channel_name: 'general', preview: 'Всё ок' },
    ];
    expect(filterThreadsList(threads, 'pgbouncer oomkilled').map((t) => t.id)).toEqual(['th-1']);
    expect(filterThreadsList(threads, '').map((t) => t.id)).toEqual(['th-1', 'th-2']);
  });
});
