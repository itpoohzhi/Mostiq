// @vitest-environment jsdom
import { cleanup, render, screen, act } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { IndexerPill, type IndexerPillProps } from '../components/IndexerPill';
import { DISPLAY_WINDOW_TITLE } from '../lib/displayBrand';
import { check } from '../../../../scripts/lib/brand-invariants.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const temps: string[] = [];
const titleFiles = ['apps/desktop/index.html', 'apps/desktop/electron/windows.mjs',
  'apps/desktop/src/lib/displayBrand.ts', 'apps/desktop/src/main.tsx'];
const renderer = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock('react-dom/client', () => ({ createRoot: () => renderer }));
vi.mock('../App', () => ({ default: () => null }));

function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mostiq-v18-brand-'));
  temps.push(dir);
  for (const rel of [...titleFiles, 'apps/desktop/src/components/TopBar.tsx', 'apps/desktop/electron/assets/app-icon.png']) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    copyFileSync(join(root, rel), join(dir, rel));
  }
  return dir;
}

function pill(patch: Partial<NonNullable<IndexerPillProps['progress']>> = {}) {
  return render(<IndexerPill progress={{ phase: 'backfill', done_channels: 3, total_channels: 10, ...patch }} />);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  renderer.render.mockReset();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('UX-v18: текстовый бренд и заголовок окна', () => {
  it('проверяет текущий снимок без нарушений', () => {
    expect(check(root)).toEqual([]);
    expect(check(fixture())).toEqual([]);
  });

  for (const rel of titleFiles) {
    it(`ловит регрессию заголовка в ${rel}`, () => {
      const dir = fixture();
      const file = join(dir, rel);
      const source = readFileSync(file, 'utf8');
      writeFileSync(file, source.replace(rel.endsWith('main.tsx')
        ? 'document.title = DISPLAY_WINDOW_TITLE;' : DISPLAY_WINDOW_TITLE, 'WRONG_TITLE'));
      expect(check(dir).some((issue: string) => issue.includes('R-BRAND-03'))).toBe(true);
    });
  }

  it('ловит возврат картинки в TopBar и удалённого PNG-ассета', () => {
    const dir = fixture();
    writeFileSync(join(dir, 'apps/desktop/src/components/TopBar.tsx'), '<img src="brand" />');
    expect(check(dir).some((issue: string) => issue.includes('R-BRAND-01'))).toBe(true);
    copyFileSync(join(root, 'apps/desktop/src/components/TopBar.tsx'), join(dir, 'apps/desktop/src/components/TopBar.tsx'));
    const assets = join(dir, 'apps/desktop/src/assets');
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, `${['giga', 'mostiq', 'logo'].join('-')}.png`), 'forbidden');
    expect(check(dir).some((issue: string) => issue.includes('forbidden TopBar logo'))).toBe(true);
  });

  it('ставит document.title до первого render', async () => {
    document.title = 'Прежний заголовок';
    const container = document.createElement('div');
    container.id = 'root';
    document.body.append(container);
    renderer.render.mockImplementation(() => expect(document.title).toBe(DISPLAY_WINDOW_TITLE));
    try {
      await import('../main');
      expect(renderer.render).toHaveBeenCalledOnce();
      expect(document.title).toBe('GIGA MostIQ — МостИк');
    } finally { container.remove(); }
  });
});

describe('UX-v18: IndexerPill без кнопок', () => {
  it('не показывает выдуманный статус до снимка ядра', () => {
    const { container } = render(<IndexerPill progress={null} />);
    expect(container.textContent).toBe('');
  });

  it('показывает ожидание входа', () => {
    pill({ phase: 'waiting_session' });
    expect(screen.getByRole('status').textContent).toBe('Индексация: ожидание входа');
  });

  it('показывает прогресс старого Core, ошибки, восстановление поиска и детали', () => {
    const { container } = pill({ percent: 30, degraded_channels: 2, fts_sync_ok: false, worker_alive: true });
    expect(screen.getByRole('status').textContent).toBe('Индексация 3/10 · 30% · ошибок 2 · восстановление поиска');
    expect(screen.getByRole('status').title).toContain('обработчик: активен');
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });

  it.each([{ done_channels: 9, degraded_channels: 0 }, { done_channels: 10, degraded_channels: 1 }])(
    'не показывает 100%% до полного успеха: %j', (patch) => {
      pill({ ...patch, percent: 100 });
      expect(screen.getByRole('status').textContent).toContain('99%');
    },
  );

  it('показывает 100% только при всех завершённых каналах без ошибок', () => {
    pill({ done_channels: 10, percent: 100 });
    expect(screen.getByRole('status').textContent).toBe('Индексация 10/10 · 100%');
  });

  it.each(['incremental', 'idle'] as const)('показывает актуальность %s и обновляет относительное время', (mode) => {
    vi.useFakeTimers();
    vi.setSystemTime(120_000);
    pill({ phase: 'idle', mode, done_channels: 10, incremental_last_at: 61_000 });
    expect(screen.getByRole('status').textContent).toBe('Индекс актуален · обновлено 59 с назад');
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByRole('status').textContent).toBe('Индекс актуален · обновлено 1 мин назад');
  });

  it('не сообщает актуальность незавершённого idle', () => {
    pill({ phase: 'idle', percent: 30 });
    expect(screen.getByRole('status').textContent).toBe('Индексация 3/10 · 30%');
  });
});
