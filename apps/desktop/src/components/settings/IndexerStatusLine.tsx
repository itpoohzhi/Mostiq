import type { IndexerStatus } from '../../api/batch2';

const formatRss = (bytes = 0) => `${(Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} МБ`;

const MODE_LABEL = { backfill: 'загрузка истории', incremental: 'актуализация', idle: 'ожидание' } as const;

/** «N с/мин/ч назад» от метки времени; null — ещё не обновлялось. */
export function formatAgo(at: number | null | undefined, now: number = Date.now()): string {
  if (!at) return 'ещё не обновлялось';
  const sec = Math.max(0, Math.round((now - at) / 1000));
  if (sec < 60) return `${sec} с назад`;
  if (sec < 3600) return `${Math.floor(sec / 60)} мин назад`;
  return `${Math.floor(sec / 3600)} ч назад`;
}

function hasV18(status: IndexerStatus | null): boolean {
  return Boolean(status && (status.mode || status.degraded_channels !== undefined || status.worker_alive !== undefined));
}

export function IndexerStatusLine({
  enabled,
  status,
}: {
  enabled: boolean;
  status: IndexerStatus | null;
}) {
  const errCode = status?.last_error_code && status.last_error_code !== 'NONE' ? status.last_error_code : '';
  const authHint = errCode === 'MM_SESSION_REQUIRED' ? ' · требуется вход в Mattermost' : errCode ? ` · ${errCode}` : '';
  const total = status?.total_channels ?? 0;
  const done = status?.done_channels ?? 0;
  const degraded = status?.degraded_channels ?? 0;
  // 100% показываем только когда все каналы complete и нет ошибок (честный прогресс).
  const percent = total > 0 && done === total && degraded === 0 ? 100 : Math.min(status?.percent ?? 0, 99);
  const repair = status?.fts_repair;
  return (
    <>
      <p className="muted-text" data-testid="indexer-status">
        Статус: {enabled ? 'Вкл' : 'Выкл'} ({status?.phase ?? '—'}) · RSS: {formatRss(status?.worker_rss_bytes)} · Бэклог: {status?.backlog_channels ?? 0} · Страниц: {status?.pages ?? 0}{authHint}
      </p>
      {hasV18(status) && (
        <p className="muted-text" data-testid="indexer-status-v18">
          Режим: {MODE_LABEL[status?.mode ?? 'idle']} · Каналов: {done}/{total} ({percent}%)
          {degraded > 0 ? ` · ошибок: ${degraded}` : ''} · Обновлено: {formatAgo(status?.incremental_last_at)} · Воркер: {status?.worker_alive ? 'активен' : 'не запущен'}
          {status?.fts_sync_ok === false ? ` · восстановление поиска${repair ? ` ${repair.copied}/${repair.total}` : ''}` : ''}
          {status?.missing_users ? ` · профилей к загрузке: ${status.missing_users}` : ''}
        </p>
      )}
    </>
  );
}
