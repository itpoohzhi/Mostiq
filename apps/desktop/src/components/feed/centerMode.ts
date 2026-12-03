import type { ThreadDetail, ThreadSummary } from '../../api/types';

export type CenterViewMode = 'thread' | 'channel-context';

export function resolveCenterViewMode(
  detail: ThreadDetail | null,
  selectedThread: ThreadSummary | undefined,
  channelKey: string,
): CenterViewMode {
  const passport = detail?.passport as { channel_id?: string | null } | null | undefined;
  const standalone = detail?.total_posts === 1
    && !detail.has_more_before
    && !detail.has_more_after
    && (selectedThread?.reply_count ?? 0) === 0
    && Boolean(passport?.channel_id || channelKey);
  return standalone ? 'channel-context' : 'thread';
}
