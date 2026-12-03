import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SpacingKnobs } from '../components/settings/SpacingKnobs';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('W3-G: SpacingKnobs 4 sliders & invariant validation (REQ-10)', () => {
  it('renders 4 spacing sliders and blocks group-gap > feed-gap - 4 with inline alert', () => {
    const onSetOverride = vi.fn();
    render(<SpacingKnobs density="compact" overrides={{}} onSetOverride={onSetOverride} />);

    expect(screen.getByTestId('spacing-feed-gap')).toBeTruthy();
    expect(screen.getByTestId('spacing-group-gap')).toBeTruthy();
    expect(screen.getByTestId('spacing-bubble-pad-y')).toBeTruthy();
    expect(screen.getByTestId('spacing-bubble-pad-x')).toBeTruthy();

    fireEvent.change(screen.getByTestId('spacing-group-gap'), { target: { value: '8' } });
    expect(screen.getByTestId('spacing-error')).toBeTruthy();
    expect(onSetOverride).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('spacing-group-gap'), { target: { value: '4' } });
    expect(screen.queryByTestId('spacing-error')).toBeNull();
    expect(onSetOverride).toHaveBeenCalledWith('--group-gap', '4px');
  });
});
