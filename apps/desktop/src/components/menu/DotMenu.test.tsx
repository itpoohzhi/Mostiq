import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DotMenu } from './DotMenu';

const items = [
  { id: 'one', label: 'Первый' },
  { id: 'two', label: 'Второй' },
];

afterEach(cleanup);

describe('DotMenu point anchor and header keyboard navigation', () => {
  it('opens a row context menu at the pointer', () => {
    render(
      <div data-row-key="row-1">
        <DotMenu items={items} label="Действия" testId="trigger" menuTestId="surface" />
      </div>,
    );
    fireEvent.contextMenu(screen.getByTestId('trigger').parentElement!, { clientX: 120, clientY: 140 });
    const surface = screen.getByTestId('surface');
    expect(surface.getAttribute('data-anchor')).toBe('point');
    expect(surface.getAttribute('data-placement')).toMatch(/start$/);
  });

  it('moves focus between the first menu item and the header', () => {
    render(
      <DotMenu
        items={items}
        label="Действия"
        testId="trigger"
        headerSlot={<button type="button" data-testid="header-action">Реакция</button>}
      />,
    );
    fireEvent.click(screen.getByTestId('trigger'));
    const first = screen.getByTestId('menu-item-one');
    fireEvent.keyDown(first, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByTestId('header-action'));
    fireEvent.keyDown(screen.getByTestId('header-action'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(first);
  });

  it('keeps ArrowUp wrapping when no header is present', () => {
    render(<DotMenu items={items} label="Действия" testId="trigger" />);
    fireEvent.click(screen.getByTestId('trigger'));
    fireEvent.keyDown(screen.getByTestId('menu-item-one'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByTestId('menu-item-two'));
  });
});
