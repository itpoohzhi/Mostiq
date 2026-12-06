// @vitest-environment jsdom
// UX-v20 REQ-04: информативная двухъярусная шапка треда (заголовок до 2 строк / 160 символов + строка меты).
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExtendedPassport, MmBridge, RequestOptions } from '../api/types';
import ThreadHeader from '../components/ThreadHeader';
import { displayThreadTitle, THREAD_TITLE_MAX_COMPACT, THREAD_TITLE_MAX_HEADER } from '../lib/displayLabel';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LONG = 'Стабилизация релиза платформы и постепенный план развёртывания сервиса авторизации по всем окружениям компании с учётом регрессий нагрузочного тестирования и миграции данных';

const makePassport = (over: Partial<ExtendedPassport> & { last_post_at?: number } = {}): ExtendedPassport & { last_post_at?: number } => ({
  thread_id: 'th-1', title: LONG, title_locked: 0, title_source: 'auto', status: 'needs_reply',
  channel_id: 'ch-infra', channel_name: 'cloud-infra', is_dm: false, posts_count: 7, last_post_at: 1700000000000, gist: '', pains: [], ...over,
});

function installBridge() {
  const calls: string[] = [];
  const bridge: MmBridge = {
    async request<T>(path: string, _init?: RequestOptions): Promise<T> { calls.push(path); return { settings: {}, has_token: true, llm_available: true } as T; },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 }; },
    onEvent() { return () => {}; },
  };
  window.mmApi = bridge;
  return calls;
}

afterEach(() => { cleanup(); delete window.mmApi; vi.restoreAllMocks(); });

describe('UX-v20 ThreadHeader: структура и содержимое', () => {
  it('верхний ярус: замок + заголовок + меню; нижний ярус: место/бейджи слева, источник/время/счётчик справа', () => {
    render(<ThreadHeader passport={makePassport()} onOpenPassport={vi.fn()} onOpenChannel={vi.fn()} isAlert isMuted llmAvailable />);
    const header = screen.getByTestId('slim-thread-header');
    const row = within(header).getByTestId('thread-header-row');
    const meta = within(header).getByTestId('thread-header-meta');
    expect(row.contains(within(header).getByLabelText('Замок заголовка'))).toBe(true);
    expect(row.contains(within(header).getByTestId('thread-header-title'))).toBe(true);
    expect(row.contains(within(header).getByTestId('chat-header-dot-menu'))).toBe(true);
    expect(row.contains(meta)).toBe(false);
    expect(row.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const left = meta.querySelector('.thread-header-meta__left') as HTMLElement;
    const right = meta.querySelector('.thread-header-meta__right') as HTMLElement;
    expect(within(left).getByTestId('thread-header-place').textContent).toBe('# cloud-infra');
    for (const id of ['thread-status-badge', 'thread-header-alert-badge', 'thread-header-mute-badge']) expect(within(left).getByTestId(id)).toBeTruthy();
    expect(within(right).getByTestId('thread-header-source').textContent).toBe('auto');
    expect(within(right).getByTestId('thread-header-activity')).toBeTruthy();
    expect(within(right).getByTestId('thread-header-count').textContent).toBe('• 7 сообщ.');
  });

  it('заголовок показывает до 160 символов, обрезает длиннее и хранит полный текст в title', () => {
    const { rerender } = render(<ThreadHeader passport={makePassport()} onOpenPassport={vi.fn()} llmAvailable />);
    const shown = screen.getByTestId('thread-header-title').textContent!;
    expect(shown.length).toBeGreaterThan(THREAD_TITLE_MAX_COMPACT);
    expect(shown.length).toBeLessThanOrEqual(THREAD_TITLE_MAX_HEADER);
    expect(shown).toContain('…');
    expect(screen.getByTestId('thread-header-title').getAttribute('title')).toBe(LONG);
    rerender(<ThreadHeader passport={makePassport({ title: 'Короткий заголовок' })} onOpenPassport={vi.fn()} llmAvailable />);
    expect(screen.getByTestId('thread-header-title').textContent).toBe('Короткий заголовок');
  });

  it('ЛС: заголовок «Личная переписка с …» и кликабельная метка места', () => {
    const onOpenChannel = vi.fn();
    const passport = makePassport({ title: '', is_dm: true, channel_name: 'dm-1', channel_id: 'dm-1' });
    render(<ThreadHeader passport={passport} peerName="Анна Петрова" onOpenPassport={vi.fn()} onOpenChannel={onOpenChannel} llmAvailable />);
    expect(screen.getByTestId('thread-header-title').textContent).toBe('Личная переписка с Анна Петрова');
    fireEvent.click(screen.getByTestId('thread-header-place'));
    expect(onOpenChannel).toHaveBeenCalledWith('dm-1');
  });
});

describe('UX-v20 ThreadHeader: llmAvailable от родителя', () => {
  it('при переданных пропсах не запрашивает /settings/llm и блокирует «Суммаризацию» без LLM', async () => {
    const calls = installBridge();
    render(<ThreadHeader passport={makePassport()} onOpenPassport={vi.fn()} llmAvailable={false} llmStatusReason="LLM_DISABLED" />);
    fireEvent.click(screen.getByTestId('chat-header-dot-menu'));
    const item = await screen.findByTestId('menu-item-ai-summary');
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.querySelector('.dot-menu__hint')?.textContent).toBe('LLM отключён в настройках');
    expect(calls.filter((p) => p.startsWith('/settings/llm'))).toHaveLength(0);
  });

  it('без пропсов шапка сама читает доступность LLM (обратная совместимость)', async () => {
    const calls = installBridge();
    render(<ThreadHeader passport={makePassport()} onOpenPassport={vi.fn()} />);
    await waitFor(() => expect(calls.some((p) => p.startsWith('/settings/llm'))).toBe(true));
  });
});

describe('UX-v20 displayThreadTitle: maxLen', () => {
  it('по умолчанию 64 символа; 160 — числом, опцией или полем входа', () => {
    const base = { passport_title: LONG };
    expect(displayThreadTitle(base).length).toBeLessThanOrEqual(THREAD_TITLE_MAX_COMPACT);
    expect(displayThreadTitle(base, { maxLen: 160 }).length).toBeLessThanOrEqual(160);
    expect(displayThreadTitle(base, { maxLen: 160 }).length).toBeGreaterThan(THREAD_TITLE_MAX_COMPACT);
    expect(displayThreadTitle(base, 160)).toBe(displayThreadTitle(base, { maxLen: 160 }));
    expect(displayThreadTitle({ ...base, maxLen: 160 })).toBe(displayThreadTitle(base, { maxLen: 160 }));
  });
});

describe('UX-v20 статические гейты REQ-04', () => {
  it('CSS: двухъярусная шапка, clamp на 2 строки, 0 raw-цветов; LOC-капы', () => {
    const styles = readFileSync(resolve(SRC_DIR, 'styles.css'), 'utf8');
    const controls = readFileSync(resolve(SRC_DIR, 'controls.css'), 'utf8');
    expect(styles).toMatch(/\.slim-thread-header\s*\{[^}]*min-height:\s*52px;[^}]*max-height:\s*82px;/);
    expect(styles).toMatch(/\.thread-header-title\s*\{[^}]*-webkit-line-clamp:\s*2;[^}]*white-space:\s*normal;[^}]*word-break:\s*break-word;[^}]*line-height:\s*1\.3;/);
    expect(controls).not.toMatch(/\.thread-header-title\s*\{[^}]*white-space:\s*nowrap/);
    const caps: Array<[string, number]> = [
      ['styles.css', 300], ['controls.css', 300], ['components/ThreadHeader.tsx', 150], ['components/ThreadHeaderMeta.tsx', 150],
      ['components/threadSubject.ts', 300], ['lib/displayLabel.ts', 300], ['test/ux-v20-thread-header.test.tsx', 300],
    ];
    for (const [rel, max] of caps) {
      const src = readFileSync(resolve(SRC_DIR, rel), 'utf8');
      expect(src.replace(/\n$/, '').split('\n').length, `${rel} LOC`).toBeLessThanOrEqual(max);
      if (rel.endsWith('.css')) expect(src, `${rel} raw colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    }
  });
});
