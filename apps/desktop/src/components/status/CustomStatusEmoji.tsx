import { memo } from 'react';
import type { CustomStatusDto } from '../../api/types-presence';
import { resolveEmoji } from '../../lib/emojiResolve';

export interface CustomStatusEmojiProps {
  customStatus?: CustomStatusDto | null;
  compact?: boolean;
}

/** Эмодзи кастомного статуса рядом с именем автора; tooltip — текст статуса (офлайн-резолв, без network fetch). */
export const CustomStatusEmoji = memo(function CustomStatusEmoji({ customStatus, compact = true }: CustomStatusEmojiProps) {
  const emoji = customStatus?.emoji?.trim();
  if (!customStatus || !emoji) return null;

  const resolved = resolveEmoji(emoji);
  if (!resolved) return null;
  const text = customStatus.text?.trim() || resolved.label;
  const cls = resolved.kind === 'glyph'
    ? 'emoji-glyph custom-status-emoji'
    : `emoji-badge${compact ? ' emoji-badge--compact' : ''} emoji-badge--${resolved.tone} custom-status-emoji`;

  return (
    <span
      className={cls}
      role="img"
      aria-label={`Статус: ${text}`}
      title={text}
      data-testid="custom-status-emoji"
    >
      {resolved.kind === 'glyph' ? resolved.char : resolved.text}
    </span>
  );
});
