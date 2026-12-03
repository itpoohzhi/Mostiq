import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { syncTeamChannels } from '../../api/teams';
import type { ChannelSyncState } from './channelSyncState';
import { useTeamChannelSync } from './useTeamChannelSync';

vi.mock('../../api/teams', () => ({ syncTeamChannels: vi.fn() }));

describe('useTeamChannelSync', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(syncTeamChannels).mockResolvedValue({ ok: true, channels_synced: 4 });
  });

  it('auto-syncs a suspect team once and reloads channels', async () => {
    const onReloadChannels = vi.fn();
    const { rerender } = renderHook(
      ({ state }: { state: ChannelSyncState }) => useTeamChannelSync({
        activeTeamId: 'team-a', state, onReloadChannels,
      }),
      { initialProps: { state: 'ready' } },
    );

    rerender({ state: 'dm-only-suspect' });
    await waitFor(() => expect(onReloadChannels).toHaveBeenCalledTimes(1));
    expect(syncTeamChannels).toHaveBeenCalledWith('team-a');

    rerender({ state: 'ready' });
    rerender({ state: 'dm-only-suspect' });
    await act(async () => {});
    expect(syncTeamChannels).toHaveBeenCalledTimes(1);
  });

  it.each(['error', 'truncated'] as const)('queues a switched team and ignores stale %s', async (outcome) => {
    type SyncResult = Awaited<ReturnType<typeof syncTeamChannels>>;
    let resolveA!: (value: SyncResult) => void;
    let rejectA!: (error: Error) => void;
    let resolveB!: (value: SyncResult) => void;
    vi.mocked(syncTeamChannels)
      .mockImplementationOnce(() => new Promise<SyncResult>((resolve, reject) => {
        resolveA = resolve;
        rejectA = reject;
      }))
      .mockImplementationOnce(() => new Promise<SyncResult>((resolve) => { resolveB = resolve; }));
    const onReloadChannels = vi.fn();
    const { result, rerender } = renderHook(
      ({ team }: { team: string }) => useTeamChannelSync({
        activeTeamId: team, state: 'dm-only-suspect', onReloadChannels,
      }),
      { initialProps: { team: 'team-a' } },
    );
    expect(result.current.teamSynced).toBe(false);
    rerender({ team: 'team-b' });
    expect(syncTeamChannels).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (outcome === 'error') rejectA(new Error('stale team-a error'));
      else resolveA({ ok: true, truncated: true, channels_synced: 999 });
    });
    expect(syncTeamChannels).toHaveBeenNthCalledWith(2, 'team-b');
    expect(result.current.syncError).toBeNull();
    expect(result.current.truncated).toBe(false);
    expect(result.current.total).toBeUndefined();
    expect(result.current.syncing).toBe(true);
    expect(result.current.teamSynced).toBe(false);
    expect(onReloadChannels).toHaveBeenCalledTimes(outcome === 'error' ? 0 : 1);
    await act(async () => { resolveB({ ok: true, channels_synced: 3 }); });
    expect(result.current.teamSynced).toBe(true);
    expect(result.current.total).toBe(3);
    expect(result.current.syncing).toBe(false);
  });

  it('does not mark a truncated sync complete and allows retry', async () => {
    vi.mocked(syncTeamChannels).mockResolvedValueOnce({ ok: true, truncated: true });
    const { result } = renderHook(() => useTeamChannelSync({
      activeTeamId: 'team-a', state: 'ready', onReloadChannels: vi.fn(),
    }));
    await act(async () => { await result.current.triggerSync(); });
    expect(result.current.teamSynced).toBe(false);
    expect(result.current.truncated).toBe(true);
    await act(async () => { await result.current.triggerSync(); });
    expect(result.current.teamSynced).toBe(true);
  });

  it('releases manual single-flight after an error and allows retry', async () => {
    vi.mocked(syncTeamChannels)
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ ok: true });
    const onReloadChannels = vi.fn();
    const { result } = renderHook(() => useTeamChannelSync({
      activeTeamId: 'team-a', state: 'ready', onReloadChannels,
    }));

    await act(async () => { await result.current.triggerSync(); });
    expect(result.current.syncError).toBe('boom');
    expect(result.current.syncing).toBe(false);

    await act(async () => { await result.current.triggerSync(); });
    expect(result.current.syncError).toBeNull();
    expect(syncTeamChannels).toHaveBeenCalledTimes(2);
    expect(onReloadChannels).toHaveBeenCalledTimes(1);
  });

  it('queues a manual click for an already completed team across a workspace switch', async () => {
    type SyncResult = Awaited<ReturnType<typeof syncTeamChannels>>;
    let resolveA!: (value: SyncResult) => void;
    vi.mocked(syncTeamChannels)
      .mockResolvedValueOnce({ ok: true, channels_synced: 2 })
      .mockImplementationOnce(() => new Promise<SyncResult>((resolve) => { resolveA = resolve; }))
      .mockResolvedValueOnce({ ok: true, channels_synced: 5 });
    const onReloadChannels = vi.fn();
    const { result, rerender } = renderHook(
      ({ team, state }: { team: string; state: ChannelSyncState }) => useTeamChannelSync({
        activeTeamId: team, state, onReloadChannels,
      }),
      { initialProps: { team: 'team-b', state: 'ready' as ChannelSyncState } },
    );

    await act(async () => { await result.current.triggerSync(); });
    expect(syncTeamChannels).toHaveBeenNthCalledWith(1, 'team-b');
    expect(result.current.teamSynced).toBe(true);

    rerender({ team: 'team-a', state: 'dm-only-suspect' });
    expect(syncTeamChannels).toHaveBeenNthCalledWith(2, 'team-a');

    rerender({ team: 'team-b', state: 'dm-only-suspect' });
    expect(syncTeamChannels).toHaveBeenCalledTimes(2);
    expect(result.current.syncing).toBe(false);

    act(() => { void result.current.triggerSync(); });
    expect(result.current.syncing).toBe(true);
    expect(syncTeamChannels).toHaveBeenCalledTimes(2);

    await act(async () => { resolveA({ ok: true, channels_synced: 7 }); });
    expect(syncTeamChannels).toHaveBeenCalledTimes(3);
    expect(syncTeamChannels).toHaveBeenNthCalledWith(3, 'team-b');

    await waitFor(() => expect(result.current.syncing).toBe(false));
    expect(result.current.total).toBe(5);
    expect(result.current.syncError).toBeNull();
  });
});
