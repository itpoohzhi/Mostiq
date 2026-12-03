import type { EmojiRecord } from './emojiIndex';
import './emoji.css';

export interface EmojiGridProps {
  items: readonly EmojiRecord[];
  onSelect: (emoji: EmojiRecord) => void;
  emptyText?: string;
}

export function EmojiGrid({ items, onSelect, emptyText = 'Ничего не найдено' }: EmojiGridProps) {
  if (!items.length) {
    return (
      <div className="empty-hint" data-testid="emoji-grid-empty">
        {emptyText}
      </div>
    );
  }
  return (
    <div className="emoji-picker__grid" role="grid" data-testid="emoji-grid">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="emoji-picker__cell"
          data-testid={`emoji-cell-${item.id}`}
          title={`${item.name} :${item.id}:`}
          aria-label={item.name}
          onClick={() => onSelect(item)}
        >
          {item.char}
        </button>
      ))}
    </div>
  );
}
