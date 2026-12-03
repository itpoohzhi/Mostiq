import { BUILTIN_EMOJI_UNICODE, QUICK_REACTION_NAMES } from './shortcodeMap';
import './emoji.css';

export interface QuickReactionRowProps {
  onPick: (emojiName: string) => void;
  onOpenFullPicker?: () => void;
}

export function QuickReactionRow({ onPick, onOpenFullPicker }: QuickReactionRowProps) {
  return (
    <div className="emoji-quick-row" data-testid="quick-reaction-row" role="group" aria-label="Быстрые реакции">
      {QUICK_REACTION_NAMES.map((name) => (
        <button
          key={name}
          type="button"
          className="emoji-quick-btn"
          data-testid={`quick-react-${name}`}
          aria-label={`Реакция :${name}:`}
          title={`:${name}:`}
          onClick={() => onPick(name)}
        >
          {BUILTIN_EMOJI_UNICODE[name] ?? `:${name}:`}
        </button>
      ))}
      {onOpenFullPicker && (
        <button
          type="button"
          className="emoji-quick-btn"
          data-testid="quick-react-more"
          aria-label="Все эмодзи"
          title="Все эмодзи…"
          onClick={onOpenFullPicker}
        >
          +
        </button>
      )}
    </div>
  );
}
