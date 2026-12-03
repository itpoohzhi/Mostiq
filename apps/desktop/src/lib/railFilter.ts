// Level-aware фильтр левого бокового меню (каналы L1, топики L2, треды L3) с derived-раскрытием категорий.
import type { ChannelCategory, ChannelSummary, ThreadSummary } from '../api/types';

export function normalizeSearchText(value: unknown): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeFilterQuery(query: string): string[] {
  const clean = normalizeSearchText(query);
  return clean ? clean.split(' ') : [];
}

export function matchesFilterTokens(tokens: string[], fields: unknown[]): boolean {
  if (!tokens.length) return true;
  const haystack = normalizeSearchText(fields.filter(Boolean).join(' '));
  return tokens.every((tok) => haystack.includes(tok));
}

export interface FilteredChannelTreeResult {
  channels: ChannelSummary[];
  categories: ChannelCategory[];
  derivedExpandedIds: Set<string>;
}

export function filterChannelTree(
  channels: ChannelSummary[],
  categories: ChannelCategory[],
  query: string,
): FilteredChannelTreeResult {
  const tokens = tokenizeFilterQuery(query);
  if (!tokens.length) {
    return { channels, categories, derivedExpandedIds: new Set() };
  }
  const byId = new Map(channels.map((c) => [c.id, c]));
  const matchedChannelIds = new Set<string>();
  for (const ch of channels) {
    if (matchesFilterTokens(tokens, [ch.display_name, ch.name, ch.id, ch.purpose])) {
      matchedChannelIds.add(ch.id);
    }
  }
  const derivedExpandedIds = new Set<string>();
  const visibleChannelIds = new Set(matchedChannelIds);
  const filteredCats: ChannelCategory[] = [];
  for (const cat of categories) {
    const catMatched = matchesFilterTokens(tokens, [cat.display_name, cat.id]);
    const matchingIds = catMatched
      ? cat.channel_ids.filter((id) => byId.has(id))
      : cat.channel_ids.filter((id) => matchedChannelIds.has(id));
    if (!matchingIds.length) continue;
    if (catMatched) {
      for (const id of matchingIds) visibleChannelIds.add(id);
    }
    derivedExpandedIds.add(cat.id);
    filteredCats.push({ ...cat, channel_ids: matchingIds });
  }
  return {
    channels: channels.filter((c) => visibleChannelIds.has(c.id)),
    categories: filteredCats,
    derivedExpandedIds,
  };
}

export function filterThreadsList(threads: ThreadSummary[], query: string): ThreadSummary[] {
  const tokens = tokenizeFilterQuery(query);
  if (!tokens.length) return threads;
  return threads.filter((t) => matchesFilterTokens(tokens, [
    t.title,
    t.resolved_display_name,
    t.channel_name,
    t.preview,
    t.first_preview,
    t.author_name,
    t.id,
  ]));
}
