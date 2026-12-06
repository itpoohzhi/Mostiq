import { memo } from 'react';
import { resolveEmoji } from '../../lib/emojiResolve';

export interface EmojiGlyphProps {
  name: string;
  compact?: boolean;
}

/** Безопасный рендер :shortcode: без network fetch — Unicode глиф или корпоративный бейдж. */
export const EmojiGlyph = memo(function EmojiGlyph({ name, compact = false }: EmojiGlyphProps) {
  const resolved = resolveEmoji(name);
  if (!resolved) {
    const clean = String(name || '').trim().replace(/^:|:$/g, '');
    return <span className="emoji-shortcode-raw">{`:${clean}:`}</span>;
  }
  if (resolved.kind === 'glyph') {
    return (
      <span className="emoji-glyph" role="img" aria-label={resolved.label} title={resolved.label}>
        {resolved.char}
      </span>
    );
  }
  const cls = compact
    ? `emoji-badge emoji-badge--compact emoji-badge--${resolved.tone}`
    : `emoji-badge emoji-badge--${resolved.tone}`;
  return (
    <span className={cls} role="img" aria-label={resolved.label} title={resolved.label}>
      {resolved.text}
    </span>
  );
});
