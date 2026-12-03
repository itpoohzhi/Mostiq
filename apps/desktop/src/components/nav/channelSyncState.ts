export type ChannelSyncState =
  | 'loading'
  | 'ready'
  | 'dm-only-suspect'
  | 'truncated'
  | 'empty'
  | 'error';

export interface ChannelSyncStateChannel {
  type?: string | null;
}

export interface ChannelSyncStateInput {
  activeTeamId: string;
  channels: readonly ChannelSyncStateChannel[];
  channelsLoaded: boolean;
  error?: string | null;
  truncated?: boolean;
  teamSynced?: boolean;
}

export function deriveChannelSyncState({
  activeTeamId,
  channels,
  channelsLoaded,
  error,
  truncated = false,
  teamSynced = false,
}: ChannelSyncStateInput): ChannelSyncState {
  if (error) return 'error';
  if (!channelsLoaded) return 'loading';

  const hasOnlyDirectChannels = channels.length > 0
    && channels.every((channel) => channel.type === 'D' || channel.type === 'G');
  if (truncated) return 'truncated';
  if (activeTeamId && hasOnlyDirectChannels && !teamSynced) return 'dm-only-suspect';
  if (channels.length === 0) return 'empty';
  return 'ready';
}
