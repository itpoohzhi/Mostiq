import { useEffect, useState } from 'react';
import '../styles/indexer-pill.css';

export interface IndexerPillProps {
  progress: null | {
    phase?: string; mode?: 'backfill' | 'incremental' | 'idle';
    done_channels: number; total_channels: number;
    degraded_channels?: number; percent?: number;
    current_channel?: string;
    fts_sync_ok?: boolean; incremental_last_at?: number | null; worker_alive?: boolean;
  };
}

function updatedAgo(at: number | null | undefined, now: number): string {
  if (!at || !Number.isFinite(at)) return 'время обновления неизвестно';
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  return `обновлено ${seconds < 60 ? `${seconds} с` : `${Math.floor(seconds / 60)} мин`} назад`;
}

/** Проекция состояния ядра: ошибки и незавершённые каналы не превращаются в 100 %. */
export function IndexerPill({ progress }: IndexerPillProps) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!progress?.incremental_last_at) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [progress?.incremental_last_at]);
  if (!progress) return null;

  const { phase, mode, done_channels: done, total_channels: total } = progress;
  const degraded = progress.degraded_channels ?? 0;
  const complete = total > 0 && done >= total && degraded === 0;
  const rawPercent = progress.percent ?? (total > 0 ? done / total * 100 : 0);
  const percent = complete ? 100 : Math.min(99, Math.max(0, Math.round(Number.isFinite(rawPercent) ? rawPercent : 0)));
  const waiting = phase === 'waiting_session';
  const current = !waiting && (mode === 'incremental' || phase === 'incremental'
    || ((mode ?? phase) === 'idle' && complete));
  let label = waiting ? 'Индексация: ожидание входа'
    : current ? `Индекс актуален · ${updatedAgo(progress.incremental_last_at, now)}`
      : `Индексация ${done}/${total} · ${percent}%`;
  if (degraded > 0) label += ` · ошибок ${degraded}`;
  if (progress.fts_sync_ok === false) label += ' · восстановление поиска';
  const title = `${label} · каналы: ${done}/${total}`
    + (phase ? ` · фаза: ${phase}` : '')
    + (progress.current_channel ? ` · канал: ${progress.current_channel}` : '')
    + (progress.worker_alive === undefined ? '' : ` · обработчик: ${progress.worker_alive ? 'активен' : 'остановлен'}`);

  return (
    <span className="indexer-pill" data-testid="topbar-index-progress" role="status" aria-live="polite" title={title}>
      {!waiting && !current ? <span className="indexer-pill__bar" aria-hidden="true">
        <span className="indexer-pill__fill" style={{ width: `${percent}%` }} />
      </span> : null}
      <span>{label}</span>
    </span>
  );
}
