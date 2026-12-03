import { BUILTIN_EMOJI_UNICODE, QUICK_REACTION_NAMES } from './shortcodeMap';
import './emoji.css';

export interface QuickReactionRowProps {
  names?: readonly string[];
  activeNames?: readonly string[];
  onPick: (emojiName: string) => void;
  onOpenFullPicker?: () => void;
}

export function QuickReactionRow({ names = QUICK_REACTION_NAMES, activeNames, onPick, onOpenFullPicker }: QuickReactionRowProps) {
  return (
    <div className="emoji-quick-row" data-testid="quick-reaction-row" role="group" aria-label="Быстрые реакции">
      {names.map((name) => {
        const active = activeNames?.includes(name) ?? false;
        return (
          <button
            key={name}
            type="button"
            className={active ? 'emoji-quick-btn emoji-quick-btn--active' : 'emoji-quick-btn'}
            data-testid={`quick-react-${name}`}
            aria-label={`Реакция :${name}:`}
            aria-pressed={active}
            title={`:${name}:`}
            onClick={() => onPick(name)}
          >
            {BUILTIN_EMOJI_UNICODE[name] ?? `:${name}:`}
          </button>
        );
      })}
      <button
        type="button"
        className="emoji-quick-btn"
        data-testid="quick-react-more"
        aria-label="Все эмодзи"
        title="Все эмодзи…"
        onClick={() => onOpenFullPicker?.()}
      >
        +
      </button>
    </div>
  );
}
