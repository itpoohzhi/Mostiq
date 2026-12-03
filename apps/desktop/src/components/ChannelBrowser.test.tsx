import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ChannelSummary } from '../api';
import { syncTeamChannels } from '../api/teams';
import { resetActiveTeamStoreForTests } from '../lib/activeTeam';
import ChannelBrowser from './ChannelBrowser';
import { ChannelSyncBanner } from './nav/ChannelSyncBanner';

vi.mock('../api', () => ({ api: { channels: vi.fn(), channelThreads: vi.fn() } }));
vi.mock('../api/teams', () => ({ syncTeamChannels: vi.fn() }));
vi.mock('../hooks/useDraftIndex', () => ({ useDraftIndex: () => new Set<string>() }));
vi.mock('./nav/ChannelTree', () => ({ default: () => <div data-testid="channel-tree" /> }));

function renderBrowser() {
  return render(<ChannelBrowser selectedThreadId={null} onSelectThread={vi.fn()} />);
}

describe('ChannelBrowser channel sync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetActiveTeamStoreForTests('');
    vi.mocked(api.channels).mockResolvedValue({ channels: [], categories: [] });
    vi.mocked(api.channelThreads).mockResolvedValue({ threads: [] });
    vi.mocked(syncTeamChannels).mockResolvedValue({ ok: true });
  });
  afterEach(cleanup);

  it('preserves the regular empty state', async () => {
    renderBrowser();
    expect(await screen.findByTestId('channels-empty-state')).toBeTruthy();
    expect(screen.queryByTestId('channels-sync-banner')).toBeNull();
  });

  it('shows the suspect banner, auto-syncs once and hides the banner once verified', async () => {
    resetActiveTeamStoreForTests('team-a');
    const dm = { id: 'dm-1', name: 'dm', display_name: 'Иван', type: 'D' } as ChannelSummary;
    vi.mocked(api.channels).mockResolvedValue({ channels: [dm], categories: [] });
    vi.mocked(syncTeamChannels).mockResolvedValue({ ok: true, channels_synced: 1 });
    renderBrowser();

    const banner = await screen.findByTestId('channels-sync-banner');
    expect(banner.textContent).toContain('Каналы пространства не синхронизированы');
    await waitFor(() => expect(syncTeamChannels).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('channels-sync-banner')).toBeNull());
  });

  it('keeps the banner on sync failure and allows manual retry', async () => {
    resetActiveTeamStoreForTests('team-a');
    const dm = { id: 'dm-1', name: 'dm', display_name: 'Иван', type: 'D' } as ChannelSummary;
    vi.mocked(api.channels).mockResolvedValue({ channels: [dm], categories: [] });
    vi.mocked(syncTeamChannels)
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ ok: true, channels_synced: 1 });
    renderBrowser();

    const banner = await screen.findByTestId('channels-sync-banner');
    await waitFor(() => expect(syncTeamChannels).toHaveBeenCalledTimes(1));
    const button = await screen.findByRole('button', { name: 'Синхронизировать' });
    expect(banner.textContent).toContain('network');
    fireEvent.click(button);
    await waitFor(() => expect(syncTeamChannels).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId('channels-sync-banner')).toBeNull());
  });

  it('renders an honest truncation count', () => {
    render(<ChannelSyncBanner state="truncated" count={200} total={350} />);
    expect(screen.getByTestId('channels-truncated-banner').textContent)
      .toContain('Показаны 200 из 350 каналов');
  });
});
