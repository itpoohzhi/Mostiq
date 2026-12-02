import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, type ChannelCategory, type ChannelSummary, type ThreadSummary } from '../api';
import { useDraftIndex } from '../hooks/useDraftIndex';
import { HashIcon, MessageSquareIcon } from './icons';
import { formatChannelName, TopicRowItem } from './nav/ChannelRows';
import ChannelTree from './nav/ChannelTree';

export interface ChannelBrowserProps {
  selectedThreadId: string | null;
  onSelectThread: (id: string) => void;
  mmUrl?: string;
  renderChannelMenu?: (channel: ChannelSummary) => ReactNode;
  renderTopicMenu?: (topic: ThreadSummary) => ReactNode;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  /** AD-005 «Открыть ЛС»: nonce-запрос перехода на локальный dm_channel_id (0 вызовов к MM). */
  openDmRequest?: { channelId: string; nonce: number } | null;
}

const COLLAPSE_STORAGE_KEY = 'mostiq_collapsed_categories_v1';

function readCollapsedCategories(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(COLLAPSE_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
  } catch { return {}; }
}

function useChannelBrowserData(activeChannel: ChannelSummary | null) {
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [categories, setCategories] = useState<ChannelCategory[]>([]);
  const [topics, setTopics] = useState<ThreadSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.channels()
      .then((res) => { if (alive) { setChannels(res.channels); setCategories(res.categories ?? []); setError(null); } })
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

  return { channels, categories, topics, loading, error };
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

/** Channel & category tree with collapsible categories and topic drill-down. */
export default function ChannelBrowser({ selectedThreadId, onSelectThread, mmUrl, renderChannelMenu, renderTopicMenu, onReload, onNotice, openDmRequest }: ChannelBrowserProps) {
  const [activeChannel, setActiveChannel] = useState<ChannelSummary | null>(null);
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>(() => readCollapsedCategories());
  const draftIds = useDraftIndex();
  const { channels, categories, topics, loading, error } = useChannelBrowserData(activeChannel);

  // AD-005: локальный ЛС из локального справочника channels; при отсутствии — notice без падения.
  useEffect(() => {
    if (!openDmRequest) return;
    const dm = channels.find((c) => c.id === openDmRequest.channelId);
    if (dm) setActiveChannel(dm);
    else if (channels.length > 0) onNotice?.('Локальный ЛС-канал не синхронизирован');
  }, [openDmRequest, channels, onNotice]);

  const toggleCategory = useCallback((catId: string) => {
    setCollapsedMap((prev) => {
      const cat = categories.find((c) => c.id === catId);
      const current = catId in prev ? prev[catId] : Boolean(cat?.collapsed);
      const next = { ...prev, [catId]: !current };
      try { window.localStorage.setItem(COLLAPSE_STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, [categories]);

  return (
    <aside className="thread-list" aria-label="Каналы и топики" data-testid="channel-browser">
      {error && (
        <div role="alert" className="empty-card error">
          <p>Не удалось загрузить каналы или топики.</p>
          <p className="empty-hint">Проверьте подключение к Mattermost и повторите попытку ({error}).</p>
        </div>
      )}
      {activeChannel && <ActiveChannelHeader channel={activeChannel} onBack={() => setActiveChannel(null)} />}
      {loading && <p className="muted-text">{activeChannel ? 'Загрузка топиков…' : 'Загрузка каналов…'}</p>}
      {!loading && !error && !activeChannel && channels.length === 0 && (
        <div className="empty-card"><p className="empty">Каналы пока не синхронизированы</p><p className="empty-hint">Подключите Mattermost в настройках и запустите синхронизацию.</p></div>
      )}
      {!loading && !error && activeChannel && topics.length === 0 && (
        <div className="empty-card"><p className="empty">В этом канале пока нет топиков</p><p className="empty-hint">Вернитесь к списку каналов или выполните синхронизацию с Mattermost.</p></div>
      )}
      {!activeChannel && channels.length > 0 && (
        <ChannelTree
          channels={channels} categories={categories} collapsedMap={collapsedMap} draftIds={draftIds} mmUrl={mmUrl}
          onToggleCategory={toggleCategory} onSelectChannel={setActiveChannel} renderChannelMenu={renderChannelMenu}
          onReload={onReload} onNotice={onNotice}
        />
      )}
      {activeChannel && topics.length > 0 && (
        <ul className="topic-list" data-testid="channel-topic-list">
          {topics.map((topic) => (
            <li key={topic.id}>
              <TopicRowItem topic={topic} selected={selectedThreadId === topic.id} onSelect={onSelectThread} rightActionSlot={renderTopicMenu?.(topic)} />
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
