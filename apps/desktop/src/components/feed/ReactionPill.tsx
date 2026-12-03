import { resolveEmojiChar } from '../emoji/emojiIndex';
import { OFFLINE_EMOJI_INDEX } from '../emoji/EmojiPicker';
import { BUILTIN_EMOJI_UNICODE, canonicalEmojiName } from '../emoji/shortcodeMap';
import type { PostReactionSummary } from '../../api/types';
import './reactions.css';

export interface ReactionPillProps {
  reaction: PostReactionSummary;
  pending?: boolean;
  onToggle: (emojiName: string) => void;
}

function renderEmojiGlyph(emojiName: string): string {
  const canonical = canonicalEmojiName(emojiName);
  return BUILTIN_EMOJI_UNICODE[canonical]
    ?? resolveEmojiChar(OFFLINE_EMOJI_INDEX, canonical)
    ?? `:${canonical || emojiName}:`;
}

export function ReactionPill({ reaction, pending = false, onToggle }: ReactionPillProps) {
  const glyph = renderEmojiGlyph(reaction.emoji_name);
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
      <span className="reaction-pill__emoji" aria-hidden="true">{glyph}</span>
      <span className="reaction-pill__count">{reaction.count}</span>
    </button>
  );
}
