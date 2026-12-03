// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChannelBrowser from '../components/ChannelBrowser';
import IndexerAndHomeSettings from '../components/settings/IndexerAndHomeSettings';
import { resetActiveTeamStoreForTests, setActiveTeamId } from '../lib/activeTeam';
import { CATEGORIES_FIXTURE, CHANNELS_FIXTURE, THREADS_FIXTURE } from './helpers/ux-v6-fixtures';

describe('Wave 5 Rail Search (REQ-03), Teams Filter (REQ-05), Unread Clear & Agent Home', () => {
  beforeEach(() => {
    resetActiveTeamStoreForTests('');
  });

  it('ChannelBrowser filters active level only, auto-expands matched collapsed categories & sends ?team_id=', async () => {
    const reqMock = vi.fn(async (path: string) => {
      if (path.startsWith('/channels?team_id=')) {
        const tid = new URLSearchParams(path.split('?')[1]).get('team_id');
        return { channels: CHANNELS_FIXTURE.filter((c) => c.team_id === tid), categories: CATEGORIES_FIXTURE };
      }
      if (path.startsWith('/channels/ch-g/threads')) return { threads: [THREADS_FIXTURE[0]] };
      if (path === '/channels') return { channels: CHANNELS_FIXTURE, categories: CATEGORIES_FIXTURE };
      return {};
    });
    window.mmApi = { request: reqMock, onEvent: () => () => {} } as never;

    render(<ChannelBrowser selectedThreadId={null} onSelectThread={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('channel-item-ch-s')).toBeTruthy());
    // Cat 'cat-fav' is collapsed by default; searching 'GenAI' auto-expands it without losing match
    const input = screen.getByTestId('rail-search-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'GenAI' } });
    expect(screen.getByTestId('channel-item-ch-g')).toBeTruthy();
    expect(screen.queryByTestId('channel-item-ch-s')).toBeNull();
    expect(screen.getByTestId('rail-search-counter').textContent).toContain('1 из 2');

    // Esc clears filter without leaving channel tree
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.value).toBe('');

    // Switching active team refetches /channels?team_id=t-sberdev
    act(() => setActiveTeamId('t-sberdev'));
    await waitFor(() => expect(reqMock.mock.calls.some(([p]) => p === '/channels?team_id=t-sberdev')).toBe(true));
  });

  it('IndexerAndHomeSettings resolves effective_agent_home_dir and loads AGENTS.md when unconfigured', async () => {
    window.mmApi = {
      request: vi.fn(async (path: string) => {
        if (path === '/settings/indexer') return { enabled: true, revision: 1 };
        if (path === '/indexer/status') return { enabled: true, running: false, pages: 0 };
        if (path === '/settings/agent-home') {
          return { agent_home_dir: '', effective_agent_home_dir: '/Users/test/.mostiq/agents', agent_home_source: 'default', security_revision: 0 };
        }
        if (path === '/agent-home/AGENTS.md') return { content: '# Помощник в чате', sha256: 'abc' };
        return {};
      }),
      onEvent: () => () => {},
    } as never;

    render(<IndexerAndHomeSettings />);
    await waitFor(() => expect(screen.getByTestId('agent-home-effective').textContent).toContain('/Users/test/.mostiq/agents'));
    await waitFor(() => expect((screen.getByTestId('agents-md-editor') as HTMLTextAreaElement).value).toBe('# Помощник в чате'));
  });
});
