import { useCallback, useEffect, useState } from 'react';
import {
  api,
  getBridge,
  type CoreStatus,
  type NotificationItem,
  type Passport,
  type TabKey,
  type ThreadDetail,
  type ThreadSummary,
} from './api';
import { Tabs, ThreadList } from './components/Navigation';
import ThreadPassport from './components/ThreadPassport';
import MessageFeed from './components/MessageFeed';
import SearchDialog from './components/SearchDialog';
import AntiNoiseModal from './components/AntiNoiseModal';

export default function App() {
  const [tab, setTab] = useState<TabKey>('needs_reply');
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [passport, setPassport] = useState<Passport | null>(null);
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [enriching, setEnriching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [noiseOpen, setNoiseOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    api.inbox(tab)
      .then((result) => {
        if (!alive) return;
        setThreads(result.threads);
        setSelectedId((prev) => (
          prev && result.threads.some((item) => item.id === prev)
            ? prev
            : result.threads[0]?.id ?? null
        ));
      })
      .catch((err) => { if (alive) setError(String(err)); });
    return () => { alive = false; };
  }, [tab, reloadKey]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setPassport(null);
      return;
    }
    let alive = true;
    Promise.all([api.thread(selectedId), api.passport(selectedId)])
      .then(([threadData, passportData]) => {
        if (!alive) return;
        setDetail(threadData);
        const baseP = threadData.passport;
        setPassport(passportData ? {
          ...baseP,
          ...passportData,
          channel_name: passportData.channel_name ?? baseP?.channel_name,
          resolved_display_name: passportData.resolved_display_name ?? baseP?.resolved_display_name,
          is_dm: passportData.is_dm ?? baseP?.is_dm,
          pains: passportData.pains?.length ? passportData.pains : (baseP?.pains ?? []),
        } : baseP);
      })
      .catch((err) => { if (alive) setError(String(err)); });
    return () => { alive = false; };
  }, [selectedId, reloadKey]);

  useEffect(() => {
    let alive = true;
    api.status().then((value) => { if (alive) setStatus(value); }).catch(() => {});
    api.notifications()
      .then((result) => { if (alive) setNotifications(result.notifications); })
      .catch(() => {});
    return () => { alive = false; };
  }, [reloadKey]);

  useEffect(() => getBridge().onEvent((event) => {
    if (event?.title || event?.body) {
      setNotice(`${event.title ?? 'Событие'}: ${event.body ?? ''}`.trim());
    }
    setReloadKey((key) => key + 1);
  }), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const savePassport = useCallback(async (patch: Partial<Passport>) => {
    if (!selectedId) return;
    try {
      setPassport(await api.savePassport(selectedId, patch));
    } catch (err) {
      setError(String(err));
    }
  }, [selectedId]);

  const enrich = useCallback(async () => {
    if (!selectedId) return;
    setEnriching(true);
    try {
      setPassport(await api.enrich(selectedId));
    } catch (err) {
      setError(String(err));
    } finally {
      setEnriching(false);
    }
  }, [selectedId]);

  const triage = useCallback(async (action: string) => {
    if (!selectedId) return;
    try {
      await api.triage(selectedId, action);
      setReloadKey((key) => key + 1);
    } catch (err) {
      setError(String(err));
    }
  }, [selectedId]);

  const dismissNotification = useCallback(async (id: string) => {
    try {
      await api.notificationAction(id, 'dismiss');
      setNotifications((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setError(String(err));
    }
  }, []);

  const loadMoreMessages = useCallback(async () => {
    if (!selectedId || !detail?.has_more_before || !detail?.oldest_seq || loadingMore) return;
    setLoadingMore(true);
    try {
      const older = await api.thread(selectedId, { limit: 200, beforeSeq: detail.oldest_seq });
      setDetail((prev) => {
        if (!prev || prev.id !== selectedId) return prev;
        // Bounded sliding window в памяти (не более 1500 сообщений в состоянии рендерера)
        const merged = [...older.messages, ...prev.messages];
        const capped = merged.length > 1500 ? merged.slice(0, 1500) : merged;
        return {
          ...prev,
          messages: capped,
          has_more_before: older.has_more_before,
          oldest_seq: older.oldest_seq,
        };
      });
    } catch (err) {
      setError(String(err));
    } finally {
      setLoadingMore(false);
    }
  }, [selectedId, detail?.has_more_before, detail?.oldest_seq, loadingMore]);

  const closeSearch = useCallback(() => setSearchOpen(false), []);
  const closeNoise = useCallback(() => setNoiseOpen(false), []);

  return (
    <div className="app">
      <header className="topbar">
        <span className="brand">Mostiq · Мостик</span>
        <span className="core-status" data-testid="core-status">
          {status ? `core: ${status.state} · 127.0.0.1:${status.port} · ${status.dataDir}` : 'core: unknown'}
        </span>
        <button type="button" onClick={() => setSearchOpen(true)}>Поиск ⌘K</button>
        <button type="button" onClick={() => setNoiseOpen(true)}>Anti-Noise</button>
      </header>
      <Tabs value={tab} onChange={setTab} />
      {notifications.filter((item) => item.title || item.body).length > 0 && (
        <section className="notifications" aria-label="Уведомления">
          {notifications.filter((item) => item.title || item.body).slice(0, 3).map((item) => (
            <div className="notification" key={item.id}>
              <span>{[item.title, item.body].filter(Boolean).join(' — ')}</span>
              <button type="button" onClick={() => dismissNotification(item.id)}>Скрыть</button>
            </div>
          ))}
        </section>
      )}
      <div className="layout">
        <ThreadList threads={threads} selectedId={selectedId} onSelect={setSelectedId} />
        <main className="thread-pane">
          <ThreadPassport
            passport={passport}
            busy={enriching}
            onSave={savePassport}
            onEnrich={enrich}
            onExplain={() => setNoiseOpen(true)}
          />
          {error && <p role="alert" className="error">{error}</p>}
          {notice && <p role="status" className="notice">{notice}</p>}
          <div className="triage-actions">
            <button type="button" onClick={() => triage('done')}>Готово</button>
            <button type="button" onClick={() => triage('snooze')}>Отложить</button>
          </div>
          <MessageFeed
            messages={detail?.messages ?? []}
            threadId={selectedId}
            totalPosts={detail?.total_posts}
            hasMoreBefore={detail?.has_more_before}
            loadingMore={loadingMore}
            onLoadMore={loadMoreMessages}
          />
        </main>
      </div>
      <SearchDialog
        open={searchOpen}
        onClose={closeSearch}
        onOpenThread={(id) => { setSelectedId(id); setSearchOpen(false); }}
      />
      <AntiNoiseModal
        open={noiseOpen}
        onClose={closeNoise}
        threadId={selectedId}
        channelName={passport?.channel_name ?? ''}
      />
    </div>
  );
}
