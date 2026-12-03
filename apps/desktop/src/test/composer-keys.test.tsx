import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ComposerInput } from '../components/composer/ComposerInput';

function Harness({ onSend, initial = 'Привет' }: { onSend: () => void; initial?: string }) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [val, setVal] = useState(initial);
  const [pickerOpen, setPickerOpen] = useState(false);
  return (
    <div>
      <button type="button" data-testid="toggle-picker" onClick={() => setPickerOpen((v) => !v)}>toggle</button>
      <ComposerInput
        textareaRef={ref}
        value={val}
        pickerOpen={pickerOpen}
        onChange={setVal}
        onSend={onSend}
        onFormat={() => {}}
        onOpenLinkPopover={() => {}}
        onClosePopovers={() => setPickerOpen(false)}
      />
    </div>
  );
}

describe('W1-N: ComposerInput Enter vs Shift+Enter & IME/popover guard (REQ-05)', () => {
  it('sends on plain Enter, keeps newline on Shift+Enter, blocks Enter on IME or open picker', () => {
    const onSend = vi.fn();
    render(<Harness onSend={onSend} />);
    const input = screen.getByTestId('draft-composer-input');

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(onSend).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    fireEvent.compositionEnd(input);
    expect(onSend).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('toggle-picker'));
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});
