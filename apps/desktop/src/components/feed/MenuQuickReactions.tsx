import { EmojiPicker } from '../emoji/EmojiPicker';
import { QuickReactionRow } from '../emoji/QuickReactionRow';
import { useTopReactions } from '../emoji/useTopReactions';

export interface MenuQuickReactionsProps {
  names?: readonly string[];
  activeNames?: readonly string[];
  pickerExpanded: boolean;
  onPickerExpandedChange: (expanded: boolean) => void;
  onPick: (emojiName: string) => void;
}

export function MenuQuickReactions({
  names: providedNames, activeNames, pickerExpanded, onPickerExpandedChange, onPick,
}: MenuQuickReactionsProps) {
  const topNames = useTopReactions();
  const names = providedNames ?? topNames;

  return (
    <div className="quick-reaction-row--menu">
      <QuickReactionRow
        names={names}
        activeNames={activeNames}
        onPick={onPick}
        onOpenFullPicker={() => onPickerExpandedChange(true)}
      />
      {pickerExpanded ? (
        <div className="dot-menu__picker">
          <EmojiPicker
            onSelect={(record) => { onPick(record.id); onPickerExpandedChange(false); }}
            onClose={() => onPickerExpandedChange(false)}
          />
        </div>
      ) : null}
    </div>
  );
}
