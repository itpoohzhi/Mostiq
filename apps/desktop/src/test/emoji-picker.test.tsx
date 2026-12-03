import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EmojiPicker } from '../components/emoji/EmojiPicker';

describe('EmojiPicker offline Telegram-style (REQ-06)', () => {
  it('filters by Russian & shortcode keywords without network calls and selects emoji', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('Network call forbidden in offline EmojiPicker');
    });
    const onSelect = vi.fn();
    render(<EmojiPicker onSelect={onSelect} />);

    expect(screen.getByTestId('emoji-picker')).toBeTruthy();
    fireEvent.click(screen.getByTestId('emoji-tab-symbols'));
    expect(screen.getByTestId('emoji-cell-heart')).toBeTruthy();

    fireEvent.change(screen.getByTestId('emoji-search-input'), { target: { value: 'лайк' } });
    const plusOne = screen.getByTestId('emoji-cell-+1');
    fireEvent.click(plusOne);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: '+1', char: '👍' }));
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
