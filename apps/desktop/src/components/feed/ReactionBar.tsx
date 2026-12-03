import { useEffect, useState } from 'react';
import { EmojiPicker } from '../emoji/EmojiPicker';
import { QuickReactionRow } from '../emoji/QuickReactionRow';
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
  postId,
  reactions,
  pendingKeys,
  pickerOpen = false,
  onClosePicker,
  onToggle,
}: ReactionBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [pickerMode, setPickerMode] = useState<'closed' | 'quick' | 'full'>(() => (pickerOpen ? 'quick' : 'closed'));

  useEffect(() => {
    if (pickerOpen) setPickerMode((prev) => (prev === 'full' ? 'full' : 'quick'));
    else setPickerMode('closed');
  }, [pickerOpen]);

  const closePicker = () => {
    setPickerMode('closed');
    onClosePicker?.();
  };

  if (reactions.length === 0 && pickerMode === 'closed') return null;

  const visible = expanded || reactions.length <= OVERFLOW_LIMIT
    ? reactions
    : reactions.slice(0, OVERFLOW_LIMIT);
  const hiddenCount = reactions.length - visible.length;

  return (
    <div className="reaction-bar" data-testid={`reaction-bar-${postId}`}>
      {visible.map((r) => (
        <ReactionPill
          key={r.emoji_name}
          reaction={r}
          pending={pendingKeys?.has(`${postId}:${r.emoji_name}`) ?? false}
          onToggle={(emojiName) => onToggle(postId, emojiName)}
        />
      ))}
      {hiddenCount > 0 && (
        <button
          type="button"
          className="reaction-pill"
          data-testid={`reaction-overflow-${postId}`}
          onClick={() => setExpanded(true)}
        >
          +{hiddenCount}
        </button>
      )}
      {pickerMode === 'quick' && (
        <QuickReactionRow
          onPick={(name) => { closePicker(); onToggle(postId, name); }}
          onOpenFullPicker={() => setPickerMode('full')}
        />
      )}
      {pickerMode === 'full' && (
        <EmojiPicker
          onSelect={(rec) => { closePicker(); onToggle(postId, rec.id); }}
          onClose={closePicker}
        />
      )}
    </div>
  );
}
