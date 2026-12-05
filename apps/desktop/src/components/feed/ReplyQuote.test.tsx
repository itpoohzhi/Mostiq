import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReplyQuote } from './ReplyQuote';

describe('ReplyQuote C-30', () => {
  it('рендерит цитату, вызывает onJumpToMessage и отображает недоступное сообщение при missing=true', () => {
    const onJump = vi.fn();
    const { rerender } = render(
      <ReplyQuote
        quote={{ targetId: 'p-10', author: 'Сергей Волков', excerpt: 'Текст цитаты', missing: false }}
        onJumpToMessage={onJump}
      />,
    );

    const btn = screen.getByRole('button');
    expect(btn.textContent).toContain('Сергей Волков');
    expect(btn.textContent).toContain('Текст цитаты');
    fireEvent.click(btn);
    expect(onJump).toHaveBeenCalledWith('p-10');

    rerender(
      <ReplyQuote
        quote={{ targetId: 'p-missing', author: '', excerpt: '', missing: true }}
        onJumpToMessage={onJump}
      />,
    );
    const missingEl = screen.getByTestId('reply-quote');
    expect(missingEl.getAttribute('data-missing')).toBe('true');
    expect(missingEl.textContent).toContain('Исходное сообщение недоступно');
  });
});
