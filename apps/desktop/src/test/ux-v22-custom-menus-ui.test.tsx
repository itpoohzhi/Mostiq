// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SettingsPanel from '../components/SettingsPanel';
import type { UpdateState } from '../api/customMenuTypes';
import CustomMenusSection from '../components/settings/CustomMenusSection';
import UpdateBanner from '../components/UpdateBanner';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

afterEach(() => {
  cleanup();
  delete window.mostiqDesktop;
  vi.restoreAllMocks();
});

describe('UX-v22 REQ-02B: редактор пользовательских меню в настройках', () => {
  it('раскрывает второй раздел «Меню ссылок» при открытии из системного меню', async () => {
    const view = render(<SettingsPanel threadId={null} channelId={null} channelName="" initialSection="custom-menus" />);
    await act(async () => {});
    const toggle = screen.getByTestId('custom-menus-accordion-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByTestId(/-accordion-toggle$/)[1]).toBe(toggle);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    view.rerender(<SettingsPanel threadId={null} channelId={null} channelName="" initialSection={null} />);
    view.rerender(<SettingsPanel threadId={null} channelId={null} channelName="" initialSection="custom-menus" />);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('монтируется в SettingsPanel, загружает и сохраняет пользовательские меню', async () => {
    const savedConfigs: unknown[] = [];
    window.mostiqDesktop = {
      checkUpdate: vi.fn().mockResolvedValue({ status: 'up_to_date', manual: false }),
      downloadUpdate: vi.fn(),
      installUpdate: vi.fn(),
      setGitlabToken: vi.fn(),
      onUpdateStatus: () => () => {},
      onUpdateProgress: () => () => {},
      onUpdateReady: () => () => {},
      getCustomMenus: vi.fn().mockResolvedValue({
        ok: true,
        config: { version: 1, menus: [{ id: 'm1', label: 'Сервисы', items: [{ id: 'i1', label: 'Портал', url: 'https://portal.example.ru' }] }] },
      }),
      saveCustomMenus: vi.fn().mockImplementation(async (cfg) => {
        savedConfigs.push(cfg);
        return { ok: true, config: cfg };
      }),
    };

    render(<SettingsPanel threadId={null} channelId={null} channelName="" />);
    const toggle = screen.getByTestId('custom-menus-accordion-toggle');
    fireEvent.click(toggle);

    await waitFor(() => expect((screen.getByTestId('custom-menu-label-0') as HTMLInputElement).value).toBe('Сервисы'));
    fireEvent.click(screen.getByTestId('custom-menus-add-menu'));
    fireEvent.change(screen.getByTestId('custom-menu-label-1'), { target: { value: 'Аналитика' } });
    fireEvent.click(screen.getByTestId('custom-menu-add-item-1'));
    fireEvent.change(screen.getByTestId('custom-menu-1-item-label-0'), { target: { value: 'Дашборд' } });
    fireEvent.change(screen.getByTestId('custom-menu-1-item-url-0'), { target: { value: 'https://metrics.example.ru' } });
    fireEvent.click(screen.getByTestId('custom-menu-up-1'));

    fireEvent.click(screen.getByTestId('custom-menus-save'));
    await waitFor(() => expect(screen.getByTestId('custom-menus-status').textContent).toContain('Меню сохранены'));
    expect(savedConfigs).toHaveLength(1);
    expect((savedConfigs[0] as { menus: Array<{ label: string }> }).menus.map((m) => m.label)).toEqual(['Аналитика', 'Сервисы']);
  });

  it('отклоняет некорректный URL до вызова IPC и не перезаписывает повреждённый файл', async () => {
    const saveMock = vi.fn();
    window.mostiqDesktop = {
      checkUpdate: vi.fn().mockResolvedValue({ status: 'up_to_date', manual: false }),
      downloadUpdate: vi.fn(),
      installUpdate: vi.fn(),
      setGitlabToken: vi.fn(),
      onUpdateStatus: () => () => {},
      onUpdateProgress: () => () => {},
      onUpdateReady: () => () => {},
      getCustomMenus: vi.fn().mockResolvedValue({
        ok: true,
        config: { version: 1, menus: [{ id: 'm1', label: 'Ссылки', items: [{ id: 'i1', label: 'XSS', url: 'javascript:alert(1)' }] }] },
      }),
      saveCustomMenus: saveMock,
    };

    const first = render(<CustomMenusSection />);
    await waitFor(() => expect(screen.getByTestId('custom-menu-0-item-url-0')).toBeTruthy());
    fireEvent.click(screen.getByTestId('custom-menus-save'));
    expect(screen.getByTestId('custom-menus-error').textContent).toContain('http/https URL');
    expect(saveMock).not.toHaveBeenCalled();
    first.unmount();

    window.mostiqDesktop.getCustomMenus = vi.fn().mockResolvedValue({
      ok: false,
      errorCode: 'CUSTOM_MENUS_CORRUPT',
      errorMessage: 'Файл custom-menus.json повреждён и не был перезаписан',
    });
    render(<CustomMenusSection />);
    await waitFor(() => expect(screen.getByTestId('custom-menus-corrupt').textContent).toContain('не был перезаписан'));
    expect(screen.queryByTestId('custom-menus-save')).toBeNull();
    expect(saveMock).not.toHaveBeenCalled();
  });

  it('CustomMenusSection.tsx и custom-menus.css не содержат сырых #hex/rgb цветов', () => {
    for (const rel of ['components/settings/CustomMenusSection.tsx', 'components/settings/custom-menus.css']) {
      expect(readFileSync(resolve(SRC_DIR, rel), 'utf8')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
  });
});

describe('UX-v22 REQ-05: UpdateBanner показывает русскую диагностику и скрывает фоновые ошибки на старте', () => {
  it('скрывает фоновые ошибки и запрос токена, но показывает ручные результаты', async () => {
    let statusCb: ((s: UpdateState) => void) | null = null;
    const checkUpdate = vi.fn()
      .mockResolvedValueOnce({
        status: 'error',
        manual: false,
        errorCode: 'network_offline',
        errorMessage: 'Нет связи с GitLab (проверьте корпоративный VPN)',
      })
      .mockResolvedValueOnce({
        status: 'error',
        manual: true,
        errorCode: 'network_offline',
        errorMessage: 'Нет связи с GitLab (проверьте корпоративный VPN)',
      });
    window.mostiqDesktop = {
      checkUpdate,
      downloadUpdate: vi.fn(),
      installUpdate: vi.fn(),
      setGitlabToken: vi.fn(),
      onUpdateStatus: (cb) => { statusCb = cb; return () => {}; },
      onUpdateProgress: () => () => {},
      onUpdateReady: () => () => {},
    };

    const { container } = render(<UpdateBanner />);
    await waitFor(() => expect(checkUpdate).toHaveBeenCalledWith({ manual: false }));
    expect(container.querySelector('[data-testid="update-banner"]')).toBeNull();

    await act(async () => {
      statusCb?.({ status: 'needs_token', manual: false, errorCode: 'needs_token', errorMessage: 'Для доступа к приватному репозиторию GitLab нужен токен' });
    });
    expect(container.innerHTML).toBe('');
    await act(async () => { statusCb?.({ status: 'error', manual: false, errorCode: 'tls_error' }); });
    expect(container.innerHTML).toBe('');
    await act(async () => { statusCb?.({ status: 'needs_token', manual: true, errorMessage: 'Для доступа к приватному репозиторию GitLab нужен токен' }); });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByLabelText('Токен GitLab')).toBeTruthy();
    expect(screen.getByText('Импортировать из glab')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Для доступа к приватному репозиторию GitLab нужен токен');

    await act(async () => {
      statusCb?.({ status: 'error', manual: true, errorCode: 'network_offline', errorMessage: 'Нет связи с GitLab (проверьте корпоративный VPN)' });
    });
    expect(screen.getByRole('status').textContent).toBe('Нет связи с GitLab (проверьте корпоративный VPN)');
    fireEvent.click(screen.getByText('Повторить'));
    await waitFor(() => expect(checkUpdate).toHaveBeenCalledWith({ manual: true }));
  });
});
