import { useCallback, useEffect, useState } from 'react';
import { api, type ChannelSummary } from '../api';
import { openSafeExternalDetailed } from '../components/menu/menuActions';
import { useMarkViewed } from './useMarkViewed';

interface Options {
  coreReady: boolean;
  reloadKey: number;
  onSelectThread: (id: string, targetMessageId?: string) => void;
  onSelectChannel: (ch: ChannelSummary) => void;
  onOpenChannelsNav: () => void;
  onOpenSearch: (query: string) => void;
  onNotice: (msg: string) => void;
}

export function useCrossLinkNav({
  coreReady,
  reloadKey,
  onSelectThread,
  onSelectChannel,
  onOpenChannelsNav,
  onOpenSearch,
  onNotice,
}: Options) {
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const { viewChannel } = useMarkViewed();

  useEffect(() => {
    if (!coreReady) return;
    let alive = true;
    void api.channels()
      .then((res) => { if (alive) setChannels(res.channels ?? []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [coreReady, reloadKey]);

  const findChannel = useCallback(async (idOrSlug: string): Promise<ChannelSummary | null> => {
    const key = idOrSlug.trim().toLowerCase();
    if (!key) return null;
    const match = (list: readonly ChannelSummary[]) =>
      list.find((c) => c.id.toLowerCase() === key || c.name.toLowerCase() === key || c.display_name.toLowerCase() === key) ?? null;
    const cached = match(channels);
    if (cached) return cached;
    try {
      const res = await api.channels();
      const fresh = res.channels ?? [];
      setChannels(fresh);
      return match(fresh);
    } catch {
      return null;
    }
  }, [channels]);

  const openChannel = useCallback((idOrSlug: string) => {
    void findChannel(idOrSlug).then((ch) => {
      if (ch) {
        onOpenChannelsNav();
        onSelectChannel(ch);
        void viewChannel(ch.id); // открытие канала/ЛС = просмотр (дедуп с ChannelFeedPanel)
      } else {
        onOpenSearch(`#${idOrSlug.replace(/^[#~]/, '')}`);
      }
    });
  }, [findChannel, onOpenChannelsNav, onSelectChannel, onOpenSearch, viewChannel]);

  const openPostLink = useCallback((postId: string, externalUrl: string) => {
    void api.resolvePostContext(postId)
      .then((ctx) => {
        if (ctx?.thread_id) {
          onSelectThread(ctx.thread_id, ctx.post_id);
          return;
        }
        return openSafeExternalDetailed(externalUrl).then((res) => {
          if (!res.ok) onNotice('Не удалось открыть ссылку безопасно');
        });
      })
      .catch(() => {
        void openSafeExternalDetailed(externalUrl).then((res) => {
          if (!res.ok) onNotice('Сообщение не найдено локально');
        });
      });
  }, [onSelectThread, onNotice]);

  return { channels, openChannel, openPostLink };
}
