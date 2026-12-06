// @vitest-environment jsdom
// UX-v18 REQ-04: useIndexProgress / IndexerStatusLine / IndexerAndHomeSettings — mode, degraded, incremental, worker, FTS-repair.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreEvent, MmBridge, RequestOptions } from '../api';
import type { IndexerStatus, IndexProgressV18 } from '../api/batch2';
import { useIndexProgress } from '../hooks/useIndexProgress';
import { IndexerStatusLine, formatAgo } from '../components/settings/IndexerStatusLine';
import IndexerAndHomeSettings from '../components/settings/IndexerAndHomeSettings';
import { IndexerPill } from '../components/IndexerPill';

afterEach(() => { cleanup(); delete window.mmApi; });

function makeBridge(request: (path: string, init?: RequestOptions) => unknown, listeners = new Set<(ev: CoreEvent) => void>()): MmBridge {
  return {
    async request<T>(path: string, init?: RequestOptions): Promise<T> { return (await request(path, init)) as T; },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
    onEvent(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
}
const emit = (listeners: Set<(ev: CoreEvent) => void>, ev: Record<string, unknown>) => act(() => { for (const cb of listeners) cb(ev as unknown as CoreEvent); });

const LEGACY = { active: true, phase: 'running', indexed_posts: 10, total_posts: 10, done_channels: 2, total_channels: 4, percent: 50, cutoff_at: 1, current_channel: 'dev' };
const V18_STATUS: IndexerStatus = {
  enabled: true, phase: 'backfill', worker_rss_bytes: 40 * 1024 * 1024, pages: 7, backlog_channels: 5, last_checkpoint_at: 1, last_error_code: '',
  mode: 'backfill', total_channels: 129, done_channels: 120, degraded_channels: 3, percent: 93, worker_alive: true,
  incremental_last_at: Date.now() - 120_000, fts_sync_ok: false, fts_repair: { phase: 'copying', copied: 10, total: 100 }, missing_users: 893,
};

function Probe({ initial = null }: { initial?: IndexProgressV18 | null }) {
  const progress = useIndexProgress(true, initial);
  return <pre data-testid="probe">{JSON.stringify(progress)}</pre>;
}
const probe = () => JSON.parse(screen.getByTestId('probe').textContent || 'null') as IndexProgressV18 | null;

describe('IndexerPill: завершение индексации (F-001)', () => {
  it('показывает 0% и пустую полосу при discovery с 0/0 каналов', () => {
    const { container } = render(<IndexerPill progress={{
      phase: 'discovering', mode: 'backfill', done_channels: 0, total_channels: 0, degraded_channels: 0,
    }} />);
    expect(screen.getByRole('status').textContent).toBe('Индексация 0/0 · 0%');
    expect(screen.getByRole('status').textContent).not.toContain('100%');
    expect(container.querySelector<HTMLElement>('.indexer-pill__fill')?.style.width).toBe('0%');
  });

  it('не сообщает актуальность начального idle с 0/0 каналов', () => {
    render(<IndexerPill progress={{ mode: 'idle', done_channels: 0, total_channels: 0, degraded_channels: 0 }} />);
    expect(screen.getByRole('status').textContent).not.toContain('Индекс актуален');
  });

  it('показывает 100% при 5/5 без ошибок и актуальность после перехода в idle', () => {
    const progress = { done_channels: 5, total_channels: 5, degraded_channels: 0 };
    const { container, rerender } = render(<IndexerPill progress={{ ...progress, mode: 'backfill' }} />);
    expect(screen.getByRole('status').textContent).toBe('Индексация 5/5 · 100%');
    expect(container.querySelector<HTMLElement>('.indexer-pill__fill')?.style.width).toBe('100%');
    rerender(<IndexerPill progress={{ ...progress, mode: 'idle' }} />);
    expect(screen.getByRole('status').textContent).toContain('Индекс актуален');
  });
});

describe('useIndexProgress (UX-v18)', () => {
  it('сохраняет legacy-поля и добавляет mode / degraded / incremental / worker / fts только когда они пришли', () => {
    const listeners = new Set<(ev: CoreEvent) => void>();
    window.mmApi = makeBridge(() => ({}), listeners);
    render(<Probe />);
    emit(listeners, { type: 'index.progress', ...LEGACY });
    const legacy = probe();
    expect(legacy).toMatchObject({ done_channels: 2, total_channels: 4, percent: 50, current_channel: 'dev' });
    for (const key of ['mode', 'degraded_channels', 'incremental_last_at', 'worker_alive', 'fts_sync_ok']) expect(legacy).not.toHaveProperty(key);

    emit(listeners, {
      type: 'index.progress', ...LEGACY, phase: 'backfill', mode: 'backfill', degraded_channels: 3, incremental_last_at: 1700000000000,
      worker_alive: true, fts_sync_ok: false,
    });
    expect(probe()).toMatchObject({ mode: 'backfill', degraded_channels: 3, incremental_last_at: 1700000000000, worker_alive: true, fts_sync_ok: false });
  });

  it('разбирает indexer.status с вложенным index_progress и игнорирует неизвестный mode', () => {
    const listeners = new Set<(ev: CoreEvent) => void>();
    window.mmApi = makeBridge(() => ({}), listeners);
    render(<Probe />);
    emit(listeners, { type: 'indexer.status', enabled: true, index_progress: { ...LEGACY, mode: 'incremental', incremental_last_at: null, worker_alive: true } });
    expect(probe()).toMatchObject({ mode: 'incremental', incremental_last_at: null, worker_alive: true });
    emit(listeners, { type: 'index.progress', ...LEGACY, mode: 'weird' });
    expect(probe()).not.toHaveProperty('mode');
  });

  it('старый Core: снимок /indexer/status без новых полей парсится как раньше', async () => {
    window.mmApi = makeBridge((path) => (path === '/indexer/status' ? { index_progress: LEGACY } : {}));
    render(<Probe />);
    await waitFor(() => expect(probe()).toMatchObject({ phase: 'running', percent: 50 }));
  });
});

describe('IndexerStatusLine (UX-v18)', () => {
  it('показывает режим, каналы, ошибки, «обновлено N назад», воркер и восстановление поиска; не показывает 100% при ошибках', () => {
    render(<IndexerStatusLine enabled status={V18_STATUS} />);
    expect(screen.getByTestId('indexer-status').textContent).toContain('Бэклог: 5');
    const text = screen.getByTestId('indexer-status-v18').textContent || '';
    expect(text).toContain('Режим: загрузка истории');
    expect(text).toContain('Каналов: 120/129 (93%)');
    expect(text).toContain('ошибок: 3');
    expect(text).toContain('Обновлено: 2 мин назад');
    expect(text).toContain('Воркер: активен');
    expect(text).toContain('восстановление поиска 10/100');
    expect(text).toContain('профилей к загрузке: 893');
    cleanup();
    render(<IndexerStatusLine enabled status={{ ...V18_STATUS, done_channels: 129, percent: 100, fts_sync_ok: true, fts_repair: null }} />);
    expect(screen.getByTestId('indexer-status-v18').textContent).toContain('(99%)');
    expect(screen.getByTestId('indexer-status-v18').textContent).not.toContain('восстановление поиска');
    cleanup();
    render(<IndexerStatusLine enabled status={{ ...V18_STATUS, done_channels: 129, degraded_channels: 0, percent: 100, mode: 'incremental' }} />);
    expect(screen.getByTestId('indexer-status-v18').textContent).toContain('(100%)');
    expect(screen.getByTestId('indexer-status-v18').textContent).toContain('Режим: актуализация');
  });

  it('legacy-статус без новых полей рисует только прежнюю строку', () => {
    const { enabled, phase, worker_rss_bytes, pages, backlog_channels, last_checkpoint_at, last_error_code } = V18_STATUS;
    render(<IndexerStatusLine enabled status={{ enabled, phase, worker_rss_bytes, pages, backlog_channels, last_checkpoint_at, last_error_code }} />);
    expect(screen.getByTestId('indexer-status').textContent).toContain('RSS: 40.0 МБ');
    expect(screen.queryByTestId('indexer-status-v18')).toBeNull();
  });

  it('formatAgo: секунды / минуты / часы / никогда', () => {
    const now = 1_000_000_000;
    expect(formatAgo(now - 5_000, now)).toBe('5 с назад');
    expect(formatAgo(now - 150_000, now)).toBe('2 мин назад');
    expect(formatAgo(now - 7_300_000, now)).toBe('2 ч назад');
    expect(formatAgo(null, now)).toBe('ещё не обновлялось');
  });
});

describe('IndexerAndHomeSettings (UX-v18)', () => {
  it('рисует расширенный статус и по «Запустить» сообщает, что воркер разбужен', async () => {
    const calls: string[] = [];
    window.mmApi = makeBridge((path, init) => {
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (path === '/settings/indexer') return { enabled: true, revision: 1 };
      if (path === '/indexer/status') return V18_STATUS;
      if (path === '/indexer/run') return { skipped: false, pages: 0, status: { ...V18_STATUS, phase: 'incremental', mode: 'incremental' } };
      return {};
    });
    render(<IndexerAndHomeSettings />);
    fireEvent.click(screen.getByTestId('indexer-accordion-toggle'));
    await waitFor(() => expect(screen.getByTestId('indexer-status-v18').textContent).toContain('Каналов: 120/129'));
    fireEvent.click(screen.getByTestId('indexer-menu'));
    fireEvent.click(await screen.findByTestId('menu-item-indexer-run'));
    await waitFor(() => expect(screen.getByTestId('indexer-msg').textContent).toContain('Индексация запущена'));
    expect(calls).toContain('POST /indexer/run');
    await waitFor(() => expect(screen.getByTestId('indexer-status-v18').textContent).toContain('актуализация'));
  });
});
