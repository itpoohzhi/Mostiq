import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MenuQuickReactions } from './MenuQuickReactions';

vi.mock('../emoji/useTopReactions', () => ({
  useTopReactions: () => ['+1', 'heart', 'fire', 'rocket', 'eyes', 'white_check_mark', 'tada', 'clap'],
}));

afterEach(cleanup);

function Harness({ onPick }: { onPick: (name: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <MenuQuickReactions
      activeNames={['heart']}
      pickerExpanded={expanded}
      onPickerExpandedChange={setExpanded}
      onPick={onPick}
    />
  );
}

describe('MenuQuickReactions', () => {
  it('renders eight quick reactions and expands the inline picker', () => {
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    expect(screen.getByTestId('quick-reaction-row')).toBeTruthy();
    expect(screen.getByTestId('quick-react-clap')).toBeTruthy();
    expect(screen.getByTestId('quick-react-heart').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('quick-react-fire'));
    expect(onPick).toHaveBeenCalledWith('fire');
    fireEvent.click(screen.getByTestId('quick-react-more'));
    expect(screen.getByTestId('emoji-picker')).toBeTruthy();
  });
});
