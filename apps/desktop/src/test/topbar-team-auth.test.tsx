// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MmConnectionSection } from '../components/settings/MmConnectionSection';
import { TopBar } from '../components/TopBar';
import { getActiveTeamIdSnapshot, resetActiveTeamStoreForTests } from '../lib/activeTeam';
import { TEAMS_FIXTURE } from './helpers/ux-v6-fixtures';

describe('Wave 5 TopBar (0 buttons), TeamSwitcher (REQ-05/06) & MmConnectionSection (REQ-09)', () => {
  beforeEach(() => {
    resetActiveTeamStoreForTests('');
    window.mmApi = {
      request: vi.fn(async (path: string) => (path === '/teams' ? { teams: TEAMS_FIXTURE } : {})),
      onEvent: () => () => {},
    } as never;
  });

  it('TopBar renders zero <button> elements and switches Mattermost teams via <details>', async () => {
    const { container } = render(
      <TopBar
        status={{ state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 }}
        meName="aazhiryakov"
        mmUrl="https://mm.sberdevices.ru"
      />,
    );
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
    expect(container.querySelector('.brand .brand-corner-top')?.textContent).toBe('Giga');
    expect(container.querySelector('.brand .brand-corner-bottom')?.textContent).toBe('MostIQ');
    await waitFor(() => expect(screen.getByTestId('team-option-t-genai')).toBeTruthy());
    expect(screen.getByTestId('team-switcher-unread').textContent).toBe('6');
    fireEvent.click(screen.getByTestId('team-option-t-sberdev'));
    expect(getActiveTeamIdSnapshot()).toBe('t-sberdev');
    expect(screen.getByTestId('team-switcher-active-name').textContent).toBe('SBER DEVICES');
    expect(screen.getByTestId('team-switcher-unread').textContent).toBe('2');
  });

  it('MmConnectionSection disables URL and shows «Выйти» when has_session=true, restores OTP when false', () => {
    const onLogout = vi.fn();
    const onLogin = vi.fn();
    const { rerender } = render(
      <MmConnectionSection
        session={{ mm_url: 'https://mm.sberdevices.ru', has_session: true, status: 'connected', user: { username: 'aazhiryakov' } }}
        syncMsg={null}
        onUrlChange={vi.fn()}
        onLogin={onLogin}
        onSync={vi.fn()}
        onLogout={onLogout}
      />,
    );
    const input = screen.getByLabelText('Ссылка на Mattermost') as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(screen.queryByTestId('mm-login-otp-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('mm-logout-btn'));
    expect(onLogout).toHaveBeenCalledTimes(1);

    rerender(
      <MmConnectionSection
        session={{ mm_url: 'https://mm.sberdevices.ru', has_session: false, status: 'disconnected', user: null }}
        syncMsg={null}
        onUrlChange={vi.fn()}
        onLogin={onLogin}
        onSync={vi.fn()}
        onLogout={onLogout}
      />,
    );
    expect((screen.getByLabelText('Ссылка на Mattermost') as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByTestId('mm-logout-btn')).toBeNull();
    fireEvent.click(screen.getByTestId('mm-login-otp-btn'));
    expect(onLogin).toHaveBeenCalledTimes(1);
  });
});
