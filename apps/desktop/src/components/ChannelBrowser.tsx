import { useEffect, useState } from 'react';
import { api, type ChannelSummary, type ThreadSummary } from '../api';
import { displayChannelLabel, displayThreadTitle, isRawTechnicalId } from '../lib/displayLabel';
import { HashIcon, MessageSquareIcon } from './icons';

interface Props {
  selectedThreadId: string | null;
  onSelectThread: (id: string) => void;
}

function formatChannelName(channel: ChannelSummary): string {
  return displayChannelLabel({ resolved_display_name: channel.display_name, channel_name: channel.name, is_dm: channel.type === 'D', kind: channel.type });
}

/** Channel and DM browser with drill-down into channel topics. */
export default function ChannelBrowser({ selectedThreadId, onSelectThread }: Props) {
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [activeChannel, setActiveChannel] = useState<ChannelSummary | null>(null);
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
    if (!activeChannel) { setTopics([]); return; }
    let alive = true;
    setLoading(true);
    api.channelThreads(activeChannel.id)
      .then((res) => { if (alive) { setTopics(res.threads); setError(null); } })
      .catch((err) => { if (alive) setError(String(err)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [activeChannel]);

  const groups = [
    { title: 'Каналы', list: channels.filter((c) => c.type !== 'D'), isDm: false },
    { title: 'Личные сообщения (ЛС)', list: channels.filter((c) => c.type === 'D'), isDm: true },
  ].filter((grp) => grp.list.length > 0);

  return (
    <aside className="thread-list" aria-label="Каналы и топики" data-testid="channel-browser">
      {error && <div role="alert" className="empty-card error"><p>Не удалось загрузить каналы или топики.</p><p className="empty-hint">Проверьте подключение к Mattermost и повторите попытку ({error}).</p></div>}
      {activeChannel ? (
        <div>
          <button type="button" data-testid="channels-back-btn" onClick={() => setActiveChannel(null)}>← Все каналы</button>
          <p className="muted-text channel-active-title" data-testid="active-channel-title">
            {activeChannel.type === 'D' ? <MessageSquareIcon size={14} aria-hidden /> : <HashIcon size={14} aria-hidden />}
            <span>{formatChannelName(activeChannel)}</span>
          </p>
          {loading && <p className="muted-text">Загрузка топиков…</p>}
          {!loading && !error && topics.length === 0 && (
            <div className="empty-card">
              <p className="empty">В этом канале пока нет топиков</p>
              <p className="empty-hint">Вернитесь к списку каналов или выполните синхронизацию с Mattermost.</p>
            </div>
          )}
          <ul>
            {topics.map((topic) => {
              const topicTitle = displayThreadTitle({ title: isRawTechnicalId(topic.title) ? topic.resolved_display_name : topic.title, preview: topic.preview, is_dm: topic.is_dm });
              const unread = topic.unread_count ?? topic.unread ?? 0;
              return (
                <li key={topic.id}>
                  <button type="button" data-testid={`channel-topic-${topic.id}`} className={selectedThreadId === topic.id ? 'thread-item thread-item-active' : 'thread-item'} onClick={() => onSelectThread(topic.id)}>
                    <span className="thread-title">{topicTitle}</span>
                    <span className="thread-meta">
                      {unread > 0 ? <>непрочитано: <span className="tabular-nums" style={{ fontVariantNumeric: 'tabular-nums' }}>{unread}</span></> : 'топик'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <div>
          {loading && <p className="muted-text">Загрузка каналов…</p>}
          {!loading && !error && channels.length === 0 && (
            <div className="empty-card">
              <p className="empty">Каналы пока не синхронизированы</p>
              <p className="empty-hint">Подключите Mattermost в настройках и запустите синхронизацию.</p>
            </div>
          )}
          {groups.map((grp) => (
            <div key={grp.title}>
              <p className="channel-section-title">{grp.title}</p>
              <ul>
                {grp.list.map((ch) => (
                  <li key={ch.id}>
                    <button type="button" data-testid={`channel-item-${ch.id}`} className="thread-item" onClick={() => setActiveChannel(ch)}>
                      <span className="thread-title">{grp.isDm ? <MessageSquareIcon size={14} aria-hidden /> : <HashIcon size={14} aria-hidden />}<span>{formatChannelName(ch)}</span></span>
                      <span className="thread-meta-row">
                        <span className="thread-meta">топиков: <span className="tabular-nums" style={{ fontVariantNumeric: 'tabular-nums' }}>{ch.threads_count}</span></span>
                        {ch.is_alert ? <span className="alert-badge">ALERT</span> : null}
                        {ch.notify_enabled === 0 ? <span className="muted-badge">MUTE</span> : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
