import { resolveEmoji } from '../../lib/emojiResolve';
import type { PostReactionSummary } from '../../api/types';
import { EmojiGlyph } from './EmojiGlyph';
import './reactions.css';

export interface ReactionPillProps {
  reaction: PostReactionSummary;
  pending?: boolean;
  onToggle: (emojiName: string) => void;
}

export function ReactionPill({ reaction, pending = false, onToggle }: ReactionPillProps) {
  const resolved = resolveEmoji(reaction.emoji_name);
  const titleUsers = reaction.users?.length ? reaction.users.join(', ') : `:${reaction.emoji_name}:`;
  return (
    <button
      type="button"
      className="reaction-pill"
      data-testid={`reaction-pill-${reaction.emoji_name}`}
      aria-pressed={reaction.me}
      aria-busy={pending || undefined}
      title={titleUsers}
      onClick={() => onToggle(reaction.emoji_name)}
    >
      <span className="reaction-pill__emoji" aria-hidden="true">
        {resolved?.kind === 'glyph' ? resolved.char : <EmojiGlyph name={reaction.emoji_name} compact />}
      </span>
      <span className="reaction-pill__count">{reaction.count}</span>
    </button>
  );
}
