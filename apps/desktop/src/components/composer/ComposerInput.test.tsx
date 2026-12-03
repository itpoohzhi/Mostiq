import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ComposerInput } from './ComposerInput';

describe('ComposerInput auto-grow', () => {
  it('uses five rows, clamps height and resets when emptied', () => {
    const textareaRef = createRef<HTMLTextAreaElement>();
    const onChange = vi.fn();
    const props = {
      textareaRef, placeholder: 'Ответ…', onChange, onSend: vi.fn(), onFormat: vi.fn(), onOpenLinkPopover: vi.fn(),
    };
    const { rerender } = render(<ComposerInput {...props} value="" />);
    const input = screen.getByTestId('draft-composer-input') as HTMLTextAreaElement;
    expect(input.rows).toBe(5);
    expect(input.style.height).toBe('');

    Object.defineProperty(input, 'scrollHeight', { configurable: true, value: 180 });
    rerender(<ComposerInput {...props} value="Черновик" />);
    expect(input.style.height).toBe('180px');

    Object.defineProperty(input, 'scrollHeight', { configurable: true, value: 480 });
    rerender(<ComposerInput {...props} value="Очень длинный черновик" />);
    expect(input.style.height).toBe('320px');

    rerender(<ComposerInput {...props} value="" />);
    expect(input.style.height).toBe('');
    fireEvent.change(input, { target: { value: 'Новый текст' } });
    expect(onChange).toHaveBeenCalledWith('Новый текст');
  });
});
