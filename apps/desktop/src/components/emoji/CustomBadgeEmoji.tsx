import { memo } from 'react';
import { BUILTIN_EMOJI_UNICODE } from './shortcodeMap';

export interface CustomBadgeEmojiProps {
  compact?: boolean;
}

/** Компактный корпоративный бейдж :146: для встраивания в текст и реакции. */
export const CustomBadgeEmoji = memo(function CustomBadgeEmoji({ compact = true }: CustomBadgeEmojiProps) {
  return (
    <span
      className={`emoji-badge emoji-badge--neutral${compact ? ' emoji-badge--compact' : ''}`}
      style={{ borderRadius: 'var(--radius-pill)', whiteSpace: 'nowrap' }}
      role="img"
      aria-label=":146:"
      title=":146:"
    >
      {BUILTIN_EMOJI_UNICODE['146']}
    </span>
  );
});
