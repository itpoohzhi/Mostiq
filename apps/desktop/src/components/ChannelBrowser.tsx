import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { api, type ChannelSummary, type ThreadSummary } from '../api';
import { HashIcon, MessageSquareIcon } from './icons';
import { buildChannelBrowserRows, ChannelGroupHeader, ChannelRowItem, formatChannelName, TopicRowItem, type BrowserRow } from './nav/ChannelRows';

export interface ChannelBrowserProps {
  selectedThreadId: string | null;
  onSelectThread: (id: string) => void;
  renderChannelMenu?: (channel: ChannelSummary) => ReactNode;
  renderTopicMenu?: (topic: ThreadSummary) => ReactNode;
}

const INITIAL_RECT = { width: 220, height: 680 };

function estimateRowSize(row: BrowserRow | undefined): number {
  if (!row || row.kind === 'channel') return 32;
  return row.kind === 'group-header' ? 26 : 64;
}

function useWidthRemeasure(ref: RefObject<HTMLElement | null>, onResizeWidth: () => void) {
  const cbRef = useRef(onResizeWidth);
  cbRef.current = onResizeWidth;
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.clientWidth > 0 ? el.clientWidth : INITIAL_RECT.width;
    const obs = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect?.width ?? el.clientWidth;
      if (Math.abs(next - lastWidth) > 0.5) { lastWidth = next; cbRef.current(); }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [ref]);
}

function useChannelBrowserData(activeChannel: ChannelSummary | null) {
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [topics, setTopics] = useState<ThreadSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.channels()
      .then((res) => { if (alive) { setChannels(res.channels); setError(null); } })
      .catch((err) => { if (alive) setError(String(err)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    setTopics([]);
    if (!activeChannel) return;
    let alive = true;
    setLoading(true);
    api.channelThreads(activeChannel.id)
      .then((res) => { if (alive) { setTopics(res.threads); setError(null); } })
      .catch((err) => { if (alive) setError(String(err)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [activeChannel]);

  return { channels, topics, loading, error };
}

function ActiveChannelHeader({ channel, onBack }: { channel: ChannelSummary; onBack: () => void }) {
  return (
    <div className="channel-browser-header">
      <button type="button" data-testid="channels-back-btn" onClick={onBack}>← Все каналы</button>
      <p className="muted-text channel-active-title" data-testid="active-channel-title">
        {channel.type === 'D' ? <MessageSquareIcon size={14} aria-hidden /> : <HashIcon size={14} aria-hidden />}
        <span>{formatChannelName(channel)}</span>
      </p>
    </div>
  );
}

function BrowserEmptyState({ isTopics }: { isTopics: boolean }) {
  return (
    <div className="empty-card">
      <p className="empty">{isTopics ? 'В этом канале пока нет топиков' : 'Каналы пока не синхронизированы'}</p>
      <p className="empty-hint">
        {isTopics ? 'Вернитесь к списку каналов или выполните синхронизацию с Mattermost.' : 'Подключите Mattermost в настройках и запустите синхронизацию.'}
      </p>
    </div>
  );
}

/** Virtualized channel and DM browser with drill-down into channel topics. */
export default function ChannelBrowser({ selectedThreadId, onSelectThread, renderChannelMenu, renderTopicMenu }: ChannelBrowserProps) {
  const [activeChannel, setActiveChannel] = useState<ChannelSummary | null>(null);
  const { channels, topics, loading, error } = useChannelBrowserData(activeChannel);
  const listRef = useRef<HTMLElement>(null);
  const rows = useMemo(() => buildChannelBrowserRows(channels, activeChannel, topics), [channels, activeChannel, topics]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => listRef.current,
    estimateSize: (index) => estimateRowSize(rows[index]),
    overscan: 6,
    initialRect: INITIAL_RECT,
    observeElementRect: (instance, cb) => {
      if (typeof ResizeObserver === 'undefined') { cb(INITIAL_RECT); return () => {}; }
      return defaultObserveElementRect(instance, cb);
    },
    getItemKey: (index) => rows[index]?.key ?? index,
  });
  useWidthRemeasure(listRef, () => virtualizer.measure());
  useEffect(() => { try { virtualizer.scrollToOffset(0); } catch { /* JSDOM */ } }, [activeChannel, virtualizer]);

  return (
    <aside ref={listRef} className="thread-list" aria-label="Каналы и топики" data-testid="channel-browser">
      {error && (
        <div role="alert" className="empty-card error">
          <p>Не удалось загрузить каналы или топики.</p>
          <p className="empty-hint">Проверьте подключение к Mattermost и повторите попытку ({error}).</p>
        </div>
      )}
      {activeChannel && <ActiveChannelHeader channel={activeChannel} onBack={() => setActiveChannel(null)} />}
      {loading && <p className="muted-text">{activeChannel ? 'Загрузка топиков…' : 'Загрузка каналов…'}</p>}
      {!loading && !error && rows.length === 0 && <BrowserEmptyState isTopics={Boolean(activeChannel)} />}
      {rows.length > 0 && (
        <ul style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', display: 'block' }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const row = rows[vRow.index];
            if (!row) return null;
            const style = { position: 'absolute' as const, top: 0, left: 0, width: '100%', paddingBottom: row.kind === 'topic' ? '6px' : '2px', transform: `translateY(${vRow.start}px)` };
            return (
              <li key={vRow.key} data-index={vRow.index} ref={virtualizer.measureElement} style={style}>
                {row.kind === 'group-header' ? <ChannelGroupHeader title={row.title} />
                  : row.kind === 'channel' ? <ChannelRowItem channel={row.channel} isDm={row.isDm} onSelect={setActiveChannel} rightActionSlot={renderChannelMenu?.(row.channel)} />
                    : <TopicRowItem topic={row.topic} selected={selectedThreadId === row.topic.id} onSelect={onSelectThread} rightActionSlot={renderTopicMenu?.(row.topic)} />}
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
