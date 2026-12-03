import { useEffect, useMemo, useRef, useState } from 'react';
import smileysPeople from './data/emoji-smileys-people.json';
import natureFood from './data/emoji-nature-food.json';
import activityTravelObjects from './data/emoji-activity-travel-objects.json';
import symbolsFlags from './data/emoji-symbols-flags.json';
import {
  buildEmojiIndex, EMOJI_CATEGORIES, searchEmojis,
  type EmojiCategoryId, type EmojiRecord,
} from './emojiIndex';
import { EmojiGrid } from './EmojiGrid';
import './emoji.css';

const RECENT_KEY = 'mostiq_recent_emojis_v1';
const MAX_RECENT = 16;

const ALL_RECORDS = [
  ...smileysPeople,
  ...natureFood,
  ...activityTravelObjects,
  ...symbolsFlags,
] as EmojiRecord[];

export const OFFLINE_EMOJI_INDEX = buildEmojiIndex(ALL_RECORDS);

function readRecentIds(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}

function saveRecentId(id: string): void {
  try {
    const next = [id, ...readRecentIds().filter((x) => x !== id)].slice(0, MAX_RECENT);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
}

export interface EmojiPickerProps {
  onSelect: (emoji: EmojiRecord) => void;
  onClose?: () => void;
  autoFocusSearch?: boolean;
}

export function EmojiPicker({ onSelect, onClose, autoFocusSearch = true }: EmojiPickerProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<EmojiCategoryId>('smileys');
  const [recentIds, setRecentIds] = useState<string[]>(readRecentIds);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (autoFocusSearch) searchRef.current?.focus();
  }, [autoFocusSearch]);

  const items = useMemo(() => {
    if (query.trim()) return searchEmojis(OFFLINE_EMOJI_INDEX, query);
    if (category === 'recent') {
      const list = recentIds.map((id) => OFFLINE_EMOJI_INDEX.byId.get(id)).filter((x): x is EmojiRecord => Boolean(x));
      return list.length ? list : (OFFLINE_EMOJI_INDEX.byCategory.get('smileys') ?? []);
    }
    return OFFLINE_EMOJI_INDEX.byCategory.get(category) ?? [];
  }, [query, category, recentIds]);

  const handleSelect = (emoji: EmojiRecord) => {
    saveRecentId(emoji.id);
    setRecentIds((prev) => [emoji.id, ...prev.filter((x) => x !== emoji.id)].slice(0, MAX_RECENT));
    onSelect(emoji);
  };

  return (
    <div
      className="emoji-picker"
      data-testid="emoji-picker"
      role="dialog"
      aria-label="Выбор эмодзи"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } }}
    >
      <input
        ref={searchRef}
        type="search"
        className="emoji-picker__search"
        data-testid="emoji-search-input"
        placeholder="Поиск эмодзи (огонь, +1, сердце)…"
        aria-label="Поиск эмодзи"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="emoji-picker__tabs" role="tablist" aria-label="Категории эмодзи">
        {EMOJI_CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            role="tab"
            className="emoji-picker__tab"
            data-testid={`emoji-tab-${cat.id}`}
            aria-selected={!query.trim() && category === cat.id}
            title={cat.label}
            aria-label={cat.label}
            onClick={() => { setQuery(''); setCategory(cat.id); }}
          >
            {cat.icon}
          </button>
        ))}
      </div>
      <EmojiGrid items={items} onSelect={handleSelect} />
    </div>
  );
}
