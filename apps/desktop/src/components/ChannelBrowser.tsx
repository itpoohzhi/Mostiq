import { useEffect, useState } from 'react';
import { api, type ChannelSummary, type ThreadSummary } from '../api';

interface Props {
  selectedThreadId: string | null;
  onSelectThread: (id: string) => void;
}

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

  return (
    <aside className="thread-list" aria-label="Каналы и топики" data-testid="channel-browser">
      {error && <p role="alert" className="error">{error}</p>}
      {activeChannel ? (
        <div>
          <button type="button" data-testid="channels-back-btn" onClick={() => setActiveChannel(null)}>
            ← Все каналы
          </button>
          <p className="muted-text" data-testid="active-channel-title">#{activeChannel.display_name || activeChannel.name}</p>
          {loading && <p className="muted-text">Загрузка топиков…</p>}
          {!loading && topics.length === 0 && <p className="empty">В канале нет топиков</p>}
          <ul>
            {topics.map((topic) => (
              <li key={topic.id}>
                <button
                  type="button"
                  data-testid={`channel-topic-${topic.id}`}
                  className={selectedThreadId === topic.id ? 'thread-item thread-item-active' : 'thread-item'}
                  onClick={() => onSelectThread(topic.id)}
                >
                  <span className="thread-title">{topic.title}</span>
                  <span className="thread-meta">{topic.unread_count ? `непрочитано: ${topic.unread_count}` : 'топик'}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div>
          {loading && <p className="muted-text">Загрузка каналов…</p>}
          {!loading && channels.length === 0 && <p className="empty">Каналов пока нет</p>}
          {[
            { title: 'Каналы (#)', list: channels.filter((c) => c.type !== 'D'), prefix: '#' },
            { title: 'Личные сообщения (ЛС)', list: channels.filter((c) => c.type === 'D'), prefix: '💬' },
          ].filter((grp) => grp.list.length > 0).map((grp) => (
            <div key={grp.title}>
              <p className="channel-section-title">{grp.title}</p>
              <ul>
                {grp.list.map((ch) => (
                  <li key={ch.id}>
                    <button type="button" data-testid={`channel-item-${ch.id}`} className="thread-item" onClick={() => setActiveChannel(ch)}>
                      <span className="thread-title">{grp.prefix} {ch.display_name || ch.name}</span>
                      <span className="thread-meta-row">
                        <span className="thread-meta">топиков: {ch.threads_count}</span>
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
