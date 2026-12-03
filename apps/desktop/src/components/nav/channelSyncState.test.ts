import { describe, expect, it } from 'vitest';
import { deriveChannelSyncState } from './channelSyncState';

const base = {
  activeTeamId: 'team-a',
  channelsLoaded: true,
  error: null,
};

describe('deriveChannelSyncState', () => {
  it('distinguishes loading, error and empty states', () => {
    expect(deriveChannelSyncState({ ...base, channelsLoaded: false, channels: [] })).toBe('loading');
    expect(deriveChannelSyncState({ ...base, channels: [], error: 'offline' })).toBe('error');
    expect(deriveChannelSyncState({ ...base, channels: [] })).toBe('empty');
  });

  it('marks a loaded team with only direct and group channels as suspect', () => {
    const channels = [{ type: 'D' }, { type: 'G' }];
    expect(deriveChannelSyncState({ ...base, channels })).toBe('dm-only-suspect');
    expect(deriveChannelSyncState({ ...base, activeTeamId: '', channels })).toBe('ready');
    expect(deriveChannelSyncState({ ...base, channels, teamSynced: true })).toBe('ready');
    expect(deriveChannelSyncState({ ...base, channels, truncated: true })).toBe('truncated');
    expect(deriveChannelSyncState({ ...base, channels, truncated: true, teamSynced: true })).toBe('truncated');
  });

  it('returns ready for mixed channels and truncated when requested', () => {
    const channels = [{ type: 'O' }, { type: 'D' }];
    expect(deriveChannelSyncState({ ...base, channels })).toBe('ready');
    expect(deriveChannelSyncState({ ...base, channels, truncated: true })).toBe('truncated');
  });
});
