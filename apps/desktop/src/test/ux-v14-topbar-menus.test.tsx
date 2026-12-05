// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelCategory, ChannelSummary } from '../api';
import { TopBar } from '../components/TopBar';
import { TopBarProfileMenu } from '../components/status/TopBarProfileMenu';
import { ChannelRowItem } from '../components/nav/ChannelRows';
import { ChannelTreeRow } from '../components/nav/ChannelTreeRow';
import { resetActiveTeamStoreForTests } from '../lib/activeTeam';
import { APP_BRAND_NAME, BRAND_CORNER_BOTTOM, BRAND_CORNER_TOP } from '../lib/displayBrand';

const READY = { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 } as const;

describe('UX-v15: TopBar, Giga MostIQ, Profile/Status menu & Channel/DM menus', () => {
  beforeEach(() => {
    resetActiveTeamStoreForTests('');
  });
  afterEach(() => {
    cleanup();
    delete window.mmApi;
    delete (window as unknown as { mostiq?: unknown }).mostiq;
  });

  it('рендерит компактную эмблему Giga / MostIQ (без Ultra), 0 <button> в header, шестерёнка вызывает onOpenSettings, подгружает /presence/me', async () => {
    const onOpenSettings = vi.fn();
    window.mmApi = {
      request: vi.fn(async (path: string) => {
        if (path === '/teams') return { teams: [] };
        if (path === '/presence/me') return { user_id: 'u-1', status: 'away', custom_status: { emoji: 'wave', text: 'На обеде' } };
        return {};
      }),
      onEvent: () => () => {},
    } as never;

    const { container } = render(<TopBar status={READY} meName="aazhiryakov" onOpenSettings={onOpenSettings} />);
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
    expect(BRAND_CORNER_TOP).toBe('Giga');
    expect(BRAND_CORNER_BOTTOM).toBe('MostIQ');
    expect(APP_BRAND_NAME).toBe('Giga MostIQ');
    expect(container.querySelector('svg.brand-emblem')).toBeTruthy();
    const corners = container.querySelector('.brand .brand-corners');
    expect(corners?.querySelector('.brand-corner-top')?.textContent).toBe('Giga');
    expect(corners?.querySelector('.brand-corner-bottom')?.textContent).toBe('MostIQ');
    expect(container.querySelector('.brand')?.textContent ?? '').not.toMatch(/ultra/i);

    fireEvent.click(screen.getByTestId('topbar-settings-gear'));
    fireEvent.keyDown(screen.getByTestId('topbar-settings-gear'), { key: 'Enter' });
    expect(onOpenSettings).toHaveBeenCalledTimes(2);

    await waitFor(() => expect(screen.getByTestId('topbar-custom-status').textContent).toContain('На обеде'));
    expect(screen.getByTestId('presence-badge').getAttribute('data-status')).toBe('away');
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
  });

  it('выполняет все 7 действий меню профиля: custom status, online/away/dnd(+duration)/offline, ProfileModal и Log Out', async () => {
    const apiCalls: Array<{ path: string; method: string }> = [];
    const setMyStatus = vi.fn(async (status: string) => ({ ok: true, status }));
    const setCustomStatus = vi.fn(async (p: { clear?: boolean; text?: string; emoji?: string }) => ({
      ok: true, custom_status: p.clear ? null : { emoji: p.emoji ?? '', text: p.text ?? '' },
    }));
    const mmLogout = vi.fn(async () => ({ ok: true }));

    window.mmApi = {
      request: vi.fn(async (path: string, init?: { method?: string }) => {
        apiCalls.push({ path, method: init?.method ?? 'GET' });
        if (path === '/teams') return { teams: [] };
        if (path === '/presence/me') return { user_id: 'u-1', status: 'online', custom_status: null };
        if (path === '/me') return { id: 'u-1', username: 'alice', display_name: 'Алиса', email: 'alice@sber.ru', nickname: 'ali' };
        return { ok: true };
      }),
      onEvent: () => () => {},
    } as never;
    (window as unknown as { mostiq?: unknown }).mostiq = { setMyStatus, setCustomStatus, mmLogout };

    render(<TopBar status={READY} meName="alice" mmUrl="https://mm.sberdevices.ru" />);
    await waitFor(() => expect(screen.getByTestId('presence-badge').getAttribute('data-status')).toBe('online'));

    fireEvent.click(screen.getByTestId('status-option-away'));
    await waitFor(() => expect(setMyStatus).toHaveBeenCalledWith('away'));
    fireEvent.click(screen.getByTestId('status-option-dnd'));
    await waitFor(() => expect(setMyStatus).toHaveBeenCalledWith('dnd'));
    fireEvent.click(screen.getByTestId('dnd-duration-1h'));
    await waitFor(() => expect(setMyStatus).toHaveBeenLastCalledWith('dnd', { dnd_end_time: expect.any(Number) }));
    fireEvent.click(screen.getByTestId('status-option-offline'));
    await waitFor(() => expect(setMyStatus).toHaveBeenCalledWith('offline'));
    fireEvent.click(screen.getByTestId('status-option-online'));
    await waitFor(() => expect(setMyStatus).toHaveBeenCalledWith('online'));

    fireEvent.click(screen.getByTestId('profile-menu-custom-status'));
    fireEvent.change(screen.getByLabelText('Эмодзи статуса'), { target: { value: 'coffee' } });
    fireEvent.change(screen.getByLabelText('Текст статуса'), { target: { value: 'Кофе-брейк' } });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
    await waitFor(() => expect(setCustomStatus).toHaveBeenCalledWith({ emoji: 'coffee', text: 'Кофе-брейк' }));
    expect(screen.getByTestId('topbar-custom-status').textContent).toContain('Кофе-брейк');

    fireEvent.click(screen.getByTestId('profile-menu-custom-status'));
    fireEvent.click(screen.getByTestId('custom-status-clear'));
    await waitFor(() => expect(setCustomStatus).toHaveBeenCalledWith({ clear: true }));

    fireEvent.click(screen.getByTestId('profile-menu-profile'));
    await waitFor(() => expect(screen.getByTestId('profile-display-name').textContent).toBe('Алиса'));
    expect(screen.getByTestId('profile-username').textContent).toBe('@alice');
    expect(screen.getByTestId('profile-email').textContent).toBe('alice@sber.ru');
    expect(screen.getByTestId('profile-nickname').textContent).toBe('ali');
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));

    fireEvent.click(screen.getByTestId('profile-menu-logout'));
    expect(mmLogout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('logout-confirm-btn'));
    await waitFor(() => expect(mmLogout).toHaveBeenCalledWith('https://mm.sberdevices.ru'));
    await waitFor(() => expect(apiCalls.some((c) => c.path === '/mm/session' && c.method === 'DELETE')).toBe(true));
  });

  it('поддерживает Escape для модалок и не вызывает onLoggedOut при ошибке выхода', async () => {
    const mmLogout = vi.fn(async () => { throw new Error('Сбой выхода'); });
    const onLoggedOut = vi.fn();
    window.mmApi = {
      request: vi.fn(async (path: string) => {
        if (path === '/teams') return { teams: [] };
        if (path === '/presence/me') return { user_id: 'u-1', status: 'online', custom_status: null };
        if (path === '/me') return { id: 'u-1', username: 'alice', display_name: 'Алиса', email: '', nickname: '' };
        return { ok: true };
      }),
      onEvent: () => () => {},
    } as never;
    (window as unknown as { mostiq?: unknown }).mostiq = { mmLogout };

    render(<TopBarProfileMenu status="online" meName="alice" mmUrl="https://mm.sberdevices.ru" onSelectStatus={vi.fn()} onLoggedOut={onLoggedOut} />);
    expect(screen.getByTestId('presence-badge').getAttribute('data-status')).toBe('online');

    const customTrigger = screen.getByTestId('profile-menu-custom-status');
    customTrigger.focus();
    fireEvent.click(customTrigger);
    expect(screen.getByTestId('custom-status-modal')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('custom-status-modal')).toBeNull();
    expect(document.activeElement).toBe(customTrigger);

    fireEvent.click(screen.getByTestId('profile-menu-profile'));
    await waitFor(() => expect(screen.getByTestId('profile-modal')).toBeTruthy());
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('profile-modal')).toBeNull();

    fireEvent.click(screen.getByTestId('profile-menu-logout'));
    fireEvent.click(screen.getByTestId('logout-cancel-btn'));
    expect(screen.queryByTestId('logout-confirm-modal')).toBeNull();
    expect(mmLogout).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('profile-menu-logout'));
    fireEvent.click(screen.getByTestId('logout-confirm-btn'));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Сбой выхода'));
    expect(onLoggedOut).not.toHaveBeenCalled();
  });

  it('меню каналов и DM: «В избранное» и подменю «Переместить в...» (+ новая категория) без raw hex в CSS', async () => {
    const toggleFavorite = vi.fn(async () => ({ ok: true }));
    const moveChannelCategory = vi.fn(async () => ({ ok: true }));
    (window as unknown as { mostiq?: unknown }).mostiq = { toggleFavorite, moveChannelCategory };
    const onReload = vi.fn();
    const onNotice = vi.fn();
    const categories: ChannelCategory[] = [
      { id: 'cat-work', team_id: 't1', display_name: 'Проекты', type: 'custom', sort_order: 1, collapsed: false, channel_ids: [] },
    ];
    const pubChannel: ChannelSummary = { id: 'c_pub', team_id: 't1', type: 'O', name: 'dev', display_name: 'Dev', threads_count: 2, unread_count: 0 };
    const dmChannel: ChannelSummary = { id: 'c_dm', team_id: 't1', type: 'D', name: 'dm1', display_name: 'Анна', threads_count: 1, unread_count: 0 };

    render(<>
      <ChannelRowItem channel={pubChannel} isDm={false} categories={categories} onSelect={vi.fn()} onReload={onReload} onNotice={onNotice} />
      <ChannelTreeRow channel={dmChannel} categories={categories} onSelect={vi.fn()} onReload={onReload} onNotice={onNotice} />
    </>);

    fireEvent.click(screen.getByTestId('channel-dot-menu-c_pub'));
    expect(screen.queryByTestId('menu-item-channel-move-category')).toBeNull();
    fireEvent.click(screen.getByTestId('menu-item-channel-favorite-toggle'));
    await waitFor(() => expect(toggleFavorite).toHaveBeenCalledWith({ channelId: 'c_pub', teamId: 't1', favorite: true }));
    expect(onReload).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('channel-dot-menu-c_dm'));
    const moveTrigger = screen.getByTestId('menu-item-channel-move-category');
    fireEvent.click(moveTrigger);
    expect(screen.getByTestId('menu-item-move-cat-favorites')).toBeTruthy();
    expect(screen.getByTestId('menu-item-move-cat-cat-work')).toBeTruthy();
    expect(screen.getByTestId('menu-item-move-cat-direct_messages')).toBeTruthy();
    fireEvent.click(screen.getByTestId('menu-item-move-cat-cat-work'));
    await waitFor(() => expect(moveChannelCategory).toHaveBeenCalledWith({ channelId: 'c_dm', teamId: 't1', categoryId: 'cat-work' }));

    fireEvent.click(screen.getByTestId('channel-dot-menu-c_dm'));
    fireEvent.click(screen.getByTestId('menu-item-channel-move-category'));
    fireEvent.click(screen.getByTestId('menu-item-move-cat-new'));
    expect(screen.getByTestId('new-category-modal')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('new-category-modal')).toBeNull();

    fireEvent.click(screen.getByTestId('channel-dot-menu-c_dm'));
    fireEvent.click(screen.getByTestId('menu-item-channel-move-category'));
    fireEvent.click(screen.getByTestId('menu-item-move-cat-new'));
    fireEvent.change(screen.getByLabelText('Название категории'), { target: { value: 'Приоритет' } });
    fireEvent.click(screen.getByRole('button', { name: 'Создать' }));
    await waitFor(() => expect(moveChannelCategory).toHaveBeenCalledWith({ channelId: 'c_dm', teamId: 't1', displayName: 'Приоритет' }));

    const reqMock = vi.fn(async () => ({ ok: true }));
    window.mmApi = { request: reqMock, onEvent: () => () => {} } as never;
    (window as unknown as { mostiq?: unknown }).mostiq = {};
    fireEvent.click(screen.getByTestId('channel-dot-menu-c_pub'));
    fireEvent.click(screen.getByTestId('menu-item-channel-favorite-toggle'));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith('Мост подтверждения недоступен'));
    expect(reqMock).not.toHaveBeenCalled();

    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../styles/topbar-profile.css'), 'utf8');
    expect(css.split('\n').length).toBeLessThanOrEqual(180);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/i);
  });
});
