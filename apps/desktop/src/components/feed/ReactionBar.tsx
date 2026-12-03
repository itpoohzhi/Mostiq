import { useState } from 'react';
import { SmilePlusIcon } from '../iconsExtra';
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
  onToggle: (postId: string, emojiName: string) => void;
  onOpenQuickAdd?: (postId: string) => void;
}

export function ReactionBar({
  postId,
  reactions,
  pendingKeys,
  onToggle,
  onOpenQuickAdd,
}: ReactionBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [pickerMode, setPickerMode] = useState<'closed' | 'quick' | 'full'>('closed');

  const visible = expanded || reactions.length <= OVERFLOW_LIMIT
    ? reactions
    : reactions.slice(0, OVERFLOW_LIMIT);
  const hiddenCount = reactions.length - visible.length;

  const handleOpenAdd = () => {
    if (onOpenQuickAdd) { onOpenQuickAdd(postId); return; }
    setPickerMode((m) => (m === 'closed' ? 'quick' : 'closed'));
  };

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
      <button
        type="button"
        className="reaction-add-btn"
        data-testid={`post-react-add-${postId}`}
        aria-label="Добавить реакцию"
        aria-expanded={pickerMode !== 'closed'}
        title="Добавить реакцию"
        onClick={handleOpenAdd}
      >
        <SmilePlusIcon size={14} aria-hidden />
      </button>
      {pickerMode === 'quick' && (
        <QuickReactionRow
          onPick={(name) => { setPickerMode('closed'); onToggle(postId, name); }}
          onOpenFullPicker={() => setPickerMode('full')}
        />
      )}
      {pickerMode === 'full' && (
        <EmojiPicker
          onSelect={(rec) => { setPickerMode('closed'); onToggle(postId, rec.id); }}
          onClose={() => setPickerMode('closed')}
        />
      )}
    </div>
  );
}
