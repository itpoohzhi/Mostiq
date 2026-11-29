import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../App';
import { installMockBridge } from './mm-bridge-mock';

describe('T-GUI: Chrome Side Panel geometry & state persistence', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('рендерит side-panel, sticky-passport, message-feed и сохраняет поиск без console errors/warnings', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    installMockBridge();
    const { container } = render(<App />);

    const sticky = await screen.findByTestId('sticky-passport');
    const sidePanel = screen.getByTestId('side-panel');
    const layout = container.querySelector('.layout');
    const threadPane = container.querySelector('.thread-pane');
    const feed = container.querySelector('.message-feed')
      ?? container.querySelector('[data-testid="message-feed-scroll"]')
      ?? container.querySelector('[data-testid="message-feed"]');

    expect(container.querySelector('.topbar')).toBeTruthy();
    expect(screen.getByTestId('me-indicator').textContent).toMatch(/^@/);
    expect(layout?.contains(sidePanel)).toBe(true);
    expect(threadPane?.contains(sticky)).toBe(true);
    expect(feed).toBeTruthy();
    expect(threadPane?.contains(feed as Node)).toBe(true);

    const searchInput = within(sidePanel).getByLabelText('Поисковый запрос') as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: 'релиз' } });
    await waitFor(() => expect(within(sidePanel).getAllByTestId('search-group')).toHaveLength(2));

    fireEvent.click(within(sidePanel).getByRole('tab', { name: 'Паспорт' }));
    expect(screen.getByTestId('passport-panel')).toBeTruthy();

    fireEvent.click(within(sidePanel).getByRole('tab', { name: 'Настройки' }));
    expect(screen.getByTestId('settings-panel')).toBeTruthy();

    fireEvent.click(within(sidePanel).getByRole('tab', { name: 'Поиск' }));
    expect((within(sidePanel).getByLabelText('Поисковый запрос') as HTMLInputElement).value).toBe('релиз');
    expect(within(sidePanel).getAllByTestId('search-group')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Скрыть панель' }));
    expect(screen.queryByTestId('side-panel')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Боковая панель' }));
    expect(screen.getByTestId('side-panel')).toBeTruthy();
    expect((screen.getByLabelText('Поисковый запрос') as HTMLInputElement).value).toBe('релиз');

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
