import type { IndexerStatus } from '../../api/batch2';

const formatRss = (bytes = 0) => `${(Math.max(0, Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} МБ`;

export function IndexerStatusLine({
  enabled,
  status,
}: {
  enabled: boolean;
  status: IndexerStatus | null;
}) {
  const errCode = status?.last_error_code && status.last_error_code !== 'NONE' ? status.last_error_code : '';
  const authHint = errCode === 'MM_SESSION_REQUIRED' ? ' · требуется вход в Mattermost' : errCode ? ` · ${errCode}` : '';
  return (
    <p className="muted-text" data-testid="indexer-status">
      Статус: {enabled ? 'Вкл' : 'Выкл'} ({status?.phase ?? '—'}) · RSS: {formatRss(status?.worker_rss_bytes)} · Бэклог: {status?.backlog_channels ?? 0} · Страниц: {status?.pages ?? 0}{authHint}
    </p>
  );
}
