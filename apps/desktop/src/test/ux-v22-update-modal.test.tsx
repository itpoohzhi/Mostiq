// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UpdateBanner from '../components/UpdateBanner';
import type { UpdateState } from '../api/customMenuTypes';

afterEach(() => { cleanup(); delete window.mostiqDesktop; });

async function mount(state: UpdateState) {
  let emit: (next: UpdateState) => void = () => {};
  const dispose = vi.fn();
  const bridge = {
    checkUpdate: vi.fn().mockResolvedValue(state),
    downloadUpdate: vi.fn().mockResolvedValue({ status: 'downloading', version: '0.2.3', percent: 0 }),
    installUpdate: vi.fn().mockResolvedValue({ ok: true }),
    setGitlabToken: vi.fn().mockResolvedValue({ status: 'available', version: '0.2.3' }),
    onUpdateStatus: (fn: (next: UpdateState) => void) => { emit = fn; return dispose; },
    onUpdateProgress: () => dispose,
    onUpdateReady: () => dispose,
  };
  window.mostiqDesktop = bridge;
  const view = render(<UpdateBanner />);
  await act(async () => {});
  return { ...view, bridge, dispose, emit: (next: UpdateState) => act(() => emit(next)) };
}

describe('UX-v22.1: модальное обновление', () => {
  it.each([
    { status: 'idle' }, { status: 'busy' }, { status: 'up_to_date', manual: false },
    { status: 'error', manual: false, errorCode: 'network_offline' },
    { status: 'needs_token', manual: false }, { status: 'error', manual: false, errorCode: 'tls_error' },
  ])('не показывает фоновый статус %j и нижнюю панель', async (state) => {
    const { container } = await mount(state);
    expect(container.innerHTML).toBe('');
    expect(container.querySelector('footer')).toBeNull();
  });

  it.each(['ОК', 'Escape', 'backdrop', 'close'])('закрывает ручное подтверждение через %s', async (method) => {
    const { container } = await mount({ status: 'up_to_date', manual: true });
    const dialog = screen.getByRole('dialog', { name: 'Обновление Giga MostIQ' });
    expect(dialog.className).toBe('update-modal');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByText('У вас установлена последняя версия')).toBeTruthy();
    expect(container.querySelector('footer')).toBeNull();
    fireEvent.click(dialog);
    expect(screen.getByRole('dialog')).toBeTruthy();
    if (method === 'ОК') fireEvent.click(screen.getByTestId('update-modal-ok'));
    else if (method === 'Escape') fireEvent.keyDown(document, { key: 'Escape' });
    else if (method === 'close') fireEvent.click(screen.getByLabelText('Закрыть обновление'));
    else fireEvent.click(screen.getByTestId('update-banner'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('скачивает доступную версию и блокирует закрытие во время загрузки', async () => {
    const { bridge } = await mount({ status: 'available', version: '0.2.3' });
    expect(screen.getByText('Доступна версия 0.2.3. Обновить сейчас?')).toBeTruthy();
    expect(screen.getByText('Позже')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByTestId('update-modal-download')));
    expect(bridge.downloadUpdate).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('progressbar') as HTMLProgressElement).value).toBe(0);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('update-banner'));
    fireEvent.click(screen.getByLabelText('Закрыть обновление'));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('откладывает доступное обновление', async () => {
    await mount({ status: 'available', version: '0.2.3' });
    fireEvent.click(screen.getByText('Позже'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([true, false])('устанавливает готовое обновление, canAutoInstall=%s', async (canAutoInstall) => {
    const { bridge } = await mount({ status: 'ready', version: '0.2.3', canAutoInstall });
    expect(screen.getByText('Версия 0.2.3 загружена и проверена.')).toBeTruthy();
    const button = screen.getByTestId('update-banner-install');
    expect(button.textContent).toBe(canAutoInstall ? 'Установить и перезапустить' : 'Показать в Finder');
    let finish!: (result: { ok: boolean }) => void;
    bridge.installUpdate.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('update-banner'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(bridge.installUpdate).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true }));
  });

  it('показывает пароль, сохраняет токен и импортирует его из glab', async () => {
    const view = await mount({ status: 'needs_token', manual: true });
    const input = screen.getByLabelText('Токен GitLab') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(screen.getByText('Импортировать из glab')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'test-token' } });
    await act(async () => fireEvent.click(screen.getByTestId('update-banner-token-btn')));
    expect(view.bridge.setGitlabToken).toHaveBeenCalledWith({ token: 'test-token' });
    view.emit({ status: 'needs_token', manual: true });
    expect((screen.getByLabelText('Токен GitLab') as HTMLInputElement).value).toBe('');
    await act(async () => fireEvent.click(screen.getByTestId('update-banner-glab-import')));
    expect(view.bridge.setGitlabToken).toHaveBeenCalledWith({ fromGlab: true });
  });

  it('показывает ошибку и повторяет ручную проверку', async () => {
    const { bridge } = await mount({ status: 'error', manual: true });
    expect(screen.getByText('Ошибка обновления')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByText('Повторить')));
    expect(bridge.checkUpdate).toHaveBeenCalledWith({ manual: true });
  });

  it('снимает подписки при размонтировании', async () => {
    const view = await mount({ status: 'idle' });
    view.unmount();
    expect(view.dispose).toHaveBeenCalledTimes(3);
  });

  it('центрирует диалог и использует токены без сырых цветов', () => {
    const src = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const css = readFileSync(resolve(src, 'components/update-banner.css'), 'utf8');
    const tsx = readFileSync(resolve(src, 'components/UpdateBanner.tsx'), 'utf8');
    expect(css).toContain('place-items: center');
    expect(css).toContain('position: fixed');
    expect(css + tsx).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });
});
