import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../App';
import { installMockBridge } from './mm-bridge-mock';

describe('T-GUI: Workspace geometry, center search & side-panel passport persistence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('рендерит side-panel с Паспортом по центру Поиск и без console errors/warnings', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    installMockBridge();
    const { container } = render(<App />);

    const header = await screen.findByTestId('slim-thread-header');
    expect(screen.queryByTestId('sticky-passport')).toBeNull();

    const sidePanel = screen.getByTestId('side-panel');
    const layout = container.querySelector('.layout');
    const center = container.querySelector('[data-testid="center-workspace"]');
    const feed = container.querySelector('[data-testid="message-feed-scroll"]');

    expect(container.querySelector('.topbar')).toBeTruthy();
    expect(screen.getByTestId('me-indicator').textContent).toMatch(/^@/);
    expect(layout?.contains(sidePanel)).toBe(true);
    expect(center?.contains(header)).toBe(true);
    expect(feed).toBeTruthy();
    expect(center?.contains(feed as Node)).toBe(true);
    expect(screen.getByTestId('passport-panel')).toBeTruthy();

    fireEvent.click(screen.getByTestId('nav-tab-search'));
    const searchInput = await screen.findByTestId('center-search-input') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'релиз' } });
    await waitFor(() => expect(within(center as HTMLElement).getAllByTestId('search-group')).toHaveLength(2));

    // UX-v20: вкладок нет — паспорт и чат всегда показаны вместе, состояние поиска не теряется.
    expect(within(sidePanel).queryAllByRole('tab')).toHaveLength(0);
    expect(within(sidePanel).getByTestId('passport-panel')).toBeTruthy();
    expect(within(sidePanel).getByTestId('thread-chat-panel')).toBeTruthy();
    expect((screen.getByTestId('center-search-input') as HTMLInputElement).value).toBe('релиз');
    expect(within(center as HTMLElement).getAllByTestId('search-group')).toHaveLength(2);

    fireEvent.click(screen.getByTestId('edge-panel-grip'));
    expect(screen.queryByTestId('side-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('edge-panel-grip'));
    expect(screen.getByTestId('side-panel')).toBeTruthy();
    expect((screen.getByTestId('center-search-input') as HTMLInputElement).value).toBe('релиз');

    fireEvent.keyDown(window, { key: '.', metaKey: true });
    expect(screen.queryByTestId('side-panel')).toBeNull();
    fireEvent.keyDown(window, { key: ',', metaKey: true });
    expect(screen.getByTestId('settings-panel')).toBeTruthy();

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
