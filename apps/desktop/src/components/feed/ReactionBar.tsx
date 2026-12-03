import { useEffect, useState } from 'react';
import { EmojiPicker } from '../emoji/EmojiPicker';
import type { PostReactionSummary } from '../../api/types';
import { ReactionPill } from './ReactionPill';
import './reactions.css';

const OVERFLOW_LIMIT = 12;

export interface ReactionBarProps {
  postId: string;
  reactions: readonly PostReactionSummary[];
  pendingKeys?: ReadonlySet<string>;
  pickerOpen?: boolean;
  onClosePicker?: () => void;
  onToggle: (postId: string, emojiName: string) => void;
}

export function ReactionBar({
  postId, reactions, pendingKeys, pickerOpen = false, onClosePicker, onToggle,
}: ReactionBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [legacyPickerOpen, setLegacyPickerOpen] = useState(pickerOpen);

  useEffect(() => { setLegacyPickerOpen(pickerOpen); }, [pickerOpen]);

  const closePicker = () => {
    setLegacyPickerOpen(false);
    onClosePicker?.();
  };

  if (reactions.length === 0 && !legacyPickerOpen) return null;
  const visible = expanded || reactions.length <= OVERFLOW_LIMIT ? reactions : reactions.slice(0, OVERFLOW_LIMIT);
  const hiddenCount = reactions.length - visible.length;

  return (
    <div className="reaction-bar" data-testid={`reaction-bar-${postId}`}>
      {visible.map((reaction) => (
        <ReactionPill
          key={reaction.emoji_name}
          reaction={reaction}
          pending={pendingKeys?.has(`${postId}:${reaction.emoji_name}`) ?? false}
          onToggle={(emojiName) => onToggle(postId, emojiName)}
        />
      ))}
      {hiddenCount > 0 ? (
        <button type="button" className="reaction-pill" data-testid={`reaction-overflow-${postId}`} onClick={() => setExpanded(true)}>
          +{hiddenCount}
        </button>
      ) : null}
      {legacyPickerOpen ? (
        <EmojiPicker
          onSelect={(record) => { closePicker(); onToggle(postId, record.id); }}
          onClose={closePicker}
        />
      ) : null}
    </div>
  );
}
