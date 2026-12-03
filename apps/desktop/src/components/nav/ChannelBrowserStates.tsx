export interface ChannelBrowserStatesProps {
  error: string | null;
  loading: boolean;
  hasActiveChannel: boolean;
  channelsCount: number;
  topicsCount: number;
  filterQuery: string;
}

export function ChannelBrowserStates({
  error,
  loading,
  hasActiveChannel,
  channelsCount,
  topicsCount,
  filterQuery,
}: ChannelBrowserStatesProps) {
  const trimmed = filterQuery.trim();
  return (
    <>
      {error && (
        <div role="alert" className="empty-card error">
          <p>Не удалось загрузить каналы или топики.</p>
          <p className="empty-hint">Проверьте подключение к Mattermost и повторите попытку ({error}).</p>
        </div>
      )}
      {loading && <p className="muted-text">{hasActiveChannel ? 'Загрузка топиков…' : 'Загрузка каналов…'}</p>}
      {!loading && !error && !hasActiveChannel && channelsCount === 0 && (
        <div className="empty-card" data-testid="channels-empty-state">
          <p className="empty">{trimmed ? `По запросу «${trimmed}» каналы не найдены` : 'Каналы пока не синхронизированы'}</p>
          <p className="empty-hint">
            {trimmed ? 'Измените фильтр или нажмите ✕ для сброса.' : 'Подключите Mattermost в настройках и запустите синхронизацию.'}
          </p>
        </div>
      )}
      {!loading && !error && hasActiveChannel && topicsCount === 0 && (
        <div className="empty-card" data-testid="topics-empty-state">
          <p className="empty">{trimmed ? `По запросу «${trimmed}» топики не найдены` : 'В этом канале нет тредов с ответами'}</p>
          <p className="empty-hint">
            {trimmed ? 'Измените фильтр или нажмите Esc для сброса.' : 'Вернитесь к списку каналов или выполните синхронизацию с Mattermost.'}
          </p>
        </div>
      )}
    </>
  );
}
