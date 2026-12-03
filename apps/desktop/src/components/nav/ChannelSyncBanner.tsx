import type { ChannelSyncState } from './channelSyncState';

interface ChannelSyncBannerProps {
  state: ChannelSyncState;
  count: number;
  total: number;
  syncing?: boolean;
  error?: string | null;
  onSync?: () => void;
}

export function ChannelSyncBanner({
  state,
  count,
  total,
  syncing = false,
  error,
  onSync,
}: ChannelSyncBannerProps) {
  if (state === 'dm-only-suspect') {
    return (
      <div className="channel-sync-banner" data-testid="channels-sync-banner" role="status">
        <span>Каналы пространства не синхронизированы</span>
        <button
          type="button"
          className="channel-sync-action"
          disabled={syncing}
          onClick={onSync}
        >
          {syncing ? 'Синхронизация…' : 'Синхронизировать'}
        </button>
        {error && <span className="channel-sync-error" role="alert">{error}</span>}
      </div>
    );
  }

  if (state === 'truncated') {
    return (
      <div className="channel-sync-banner" data-testid="channels-truncated-banner" role="status">
        Показаны {count} из {total} каналов
      </div>
    );
  }

  return null;
}
