import { XIcon } from '../iconsExtra';
import './composer.css';

export interface ReplyTargetChipProps {
  author: string;
  excerpt?: string;
  onClear: () => void;
}

export function ReplyTargetChip({ author, excerpt = '', onClear }: ReplyTargetChipProps) {
  return (
    <div className="composer-reply-chip" data-testid="composer-reply-chip">
      <span className="composer-reply-chip__text">
        Ответ на {author}{excerpt ? `: ${excerpt}` : ''}
      </span>
      <button
        type="button"
        className="composer-reply-chip__close"
        data-testid="composer-reply-chip-clear"
        aria-label="Снять ответ на сообщение"
        onClick={onClear}
      >
        <XIcon size={12} aria-hidden />
      </button>
    </div>
  );
}
