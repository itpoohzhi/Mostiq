// Чистый офлайн-индекс эмодзи с поддержкой шорткодов Mattermost, алиасов и русских ключевых слов.
import { EMOJI_SHORTCODE_ALIASES, canonicalEmojiName } from './shortcodeMap';

export type EmojiCategoryId =
  | 'recent'
  | 'smileys'
  | 'people'
  | 'nature'
  | 'food'
  | 'activity'
  | 'travel'
  | 'objects'
  | 'symbols'
  | 'flags';

export interface EmojiRecord {
  id: string;
  char: string;
  name: string;
  keywords: readonly string[];
  category: Exclude<EmojiCategoryId, 'recent'>;
}

export interface EmojiCategoryMeta {
  id: EmojiCategoryId;
  label: string;
  icon: string;
}

export const EMOJI_CATEGORIES: readonly EmojiCategoryMeta[] = Object.freeze([
  { id: 'recent', label: 'Недавние', icon: '🕒' },
  { id: 'smileys', label: 'Смайлы', icon: '😀' },
  { id: 'people', label: 'Жесты и люди', icon: '👍' },
  { id: 'nature', label: 'Природа', icon: '🌿' },
  { id: 'food', label: 'Еда', icon: '🍕' },
  { id: 'activity', label: 'Спорт и дела', icon: '⚽' },
  { id: 'travel', label: 'Транспорт', icon: '🚀' },
  { id: 'objects', label: 'Предметы', icon: '💡' },
  { id: 'symbols', label: 'Символы', icon: '❤️' },
  { id: 'flags', label: 'Флаги', icon: '🏁' },
]);

export interface EmojiIndex {
  all: readonly EmojiRecord[];
  byId: ReadonlyMap<string, EmojiRecord>;
  byCategory: ReadonlyMap<EmojiCategoryId, readonly EmojiRecord[]>;
}

export function buildEmojiIndex(records: readonly EmojiRecord[]): EmojiIndex {
  const seen = new Set<string>();
  const all: EmojiRecord[] = [];
  const byId = new Map<string, EmojiRecord>();
  const byCategory = new Map<EmojiCategoryId, EmojiRecord[]>();

  for (const raw of records) {
    if (!raw?.id || !raw?.char) continue;
    const id = canonicalEmojiName(raw.id) || raw.id;
    if (seen.has(id)) continue;
    seen.add(id);
    const aliases = Object.entries(EMOJI_SHORTCODE_ALIASES)
      .filter(([, target]) => target === id)
      .map(([alias]) => alias);
    const mergedKeywords = Array.from(new Set([id, raw.id, ...aliases, ...raw.keywords.map((k) => k.toLowerCase())]));
    const item: EmojiRecord = { ...raw, id, keywords: mergedKeywords };
    all.push(item);
    byId.set(id, item);
    byId.set(raw.id, item);
    const list = byCategory.get(item.category) ?? [];
    list.push(item);
    byCategory.set(item.category, list);
  }

  return { all, byId, byCategory };
}

export function resolveEmojiChar(index: EmojiIndex, emojiName: string): string | null {
  const canonical = canonicalEmojiName(emojiName);
  return index.byId.get(canonical)?.char ?? index.byId.get(emojiName)?.char ?? null;
}

export function searchEmojis(index: EmojiIndex, query: string, limit = 64): EmojiRecord[] {
  const q = String(query || '').trim().replace(/^:/, '').toLowerCase();
  if (!q) return index.all.slice(0, limit);
  const canonicalQ = canonicalEmojiName(q);
  const scored: { item: EmojiRecord; score: number }[] = [];
  for (const item of index.all) {
    const idLow = item.id.toLowerCase();
    const nameLow = item.name.toLowerCase();
    if (idLow === q || idLow === canonicalQ) {
      scored.push({ item, score: 0 });
    } else if (idLow.startsWith(q) || nameLow.startsWith(q)) {
      scored.push({ item, score: 1 });
    } else if (item.keywords.some((k) => k.startsWith(q))) {
      scored.push({ item, score: 2 });
    } else if (idLow.includes(q) || nameLow.includes(q) || item.keywords.some((k) => k.includes(q))) {
      scored.push({ item, score: 3 });
    }
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, limit).map((s) => s.item);
}
