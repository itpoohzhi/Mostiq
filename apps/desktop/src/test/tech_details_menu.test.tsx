import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PassportPanel from '../components/PassportPanel';
import { TechDetailsModal } from '../components/menu/TechDetailsModal';
import { popoverManager } from '../components/menu/popoverManager';
import type { ExtendedPassport } from '../api';

const SAMPLE_PASSPORT: ExtendedPassport = {
  thread_id: 'th-101',
  channel_id: 'ch-10',
  channel_name: 'backend-dev',
  title: 'Проверка контракта API',
  title_source: 'manual',
  title_locked: 1,
  status: 'needs_reply',
  owner: 'alex',
  next_step: 'Проверить схему',
  overview: 'Обсуждение контракта диагностики',
  gist: 'Вынесли технические сведения в меню',
  tags: ['api', 'ux'],
  points: ['Убрать техблок из паспорта'],
  pains: [],
  participants: ['alex', 'sam'],
  enriched_at: 1700000000000,
  summary_window_posts: 30,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  popoverManager.reset();
  document.getElementById('mostiq-menu-layer')?.remove();
});

describe('W16: PassportPanel без техблока и TechDetailsModal', () => {
  it('PassportPanel больше не рендерит блок «Технические сведения» и сохраняет основные секции', () => {
    const { container } = render(
      <PassportPanel passport={SAMPLE_PASSPORT} busy={false} onSave={vi.fn()} onEnrich={vi.fn()} />,
    );
    expect(screen.getByTestId('passport-panel')).toBeTruthy();
    expect(screen.getByTestId('passport-overview')).toBeTruthy();
    expect(screen.getByTestId('title-lock-hint')).toBeTruthy();
    expect(screen.queryByText('Технические сведения')).toBeNull();
    expect(screen.queryByText('Копировать ID')).toBeNull();
    expect(container.querySelector('.tech-details')).toBeNull();
  });

  it('TechDetailsModal не рендерится при target=null', () => {
    render(<TechDetailsModal target={null} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('TechDetailsModal загружает GET /api/v1/threads/:id/diagnostics, скрывает секреты и не содержит nested buttons', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({
        kind: 'thread',
        thread_id: 'th-42',
        channel_id: 'ch-9',
        post_count: 14,
        needs_reply: true,
        answered_at: 1700000123000,
        secret_token: 'sk-should-never-appear',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<TechDetailsModal target={{ kind: 'thread', id: 'th-42', title: 'Релиз' }} onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById('mostiq-menu-layer')?.contains(dialog)).toBe(true);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v1/threads/th-42/diagnostics', expect.any(Object)));
    const body = screen.getByTestId('tech-details-body');
    await waitFor(() => expect(body.textContent).toContain('post_count: 14'));
    expect(body.textContent).toContain('thread_id: th-42');
    expect(body.textContent).toContain('channel_id: ch-9');
    expect(body.textContent).toContain('needs_reply: true');
    expect(body.textContent).toContain('answered_at:');
    expect(body.textContent).not.toContain('sk-should-never-appear');
    expect(dialog.querySelectorAll('button button').length).toBe(0);
  });

  it('TechDetailsModal загружает GET /api/v1/channels/:id/diagnostics и отображает index_phase', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({
        kind: 'channel',
        channel_id: 'ch-7',
        post_count: 88,
        index_phase: 'tail_sync',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<TechDetailsModal target={{ kind: 'channel', id: 'ch-7', title: 'dev' }} onClose={vi.fn()} />);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/v1/channels/ch-7/diagnostics', expect.any(Object)));
    const body = screen.getByTestId('tech-details-body');
    await waitFor(() => expect(body.textContent).toContain('index_phase: tail_sync'));
    expect(body.textContent).toContain('channel_id: ch-7');
    expect(body.textContent).toContain('post_count: 88');
  });

  it('кнопка «Скопировать ID» копирует ID и вызывает onNotice; Escape и «Закрыть» вызывают onClose', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ thread_id: 'th-77', channel_id: 'ch-1', post_count: 2, needs_reply: false, answered_at: 0 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const onClose = vi.fn();
    const onNotice = vi.fn();
    render(<TechDetailsModal target={{ kind: 'thread', id: 'th-77' }} onClose={onClose} onNotice={onNotice} />);

    fireEvent.click(screen.getByTestId('tech-details-copy-id'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('th-77'));
    expect(onNotice).toHaveBeenCalledWith('ID скопирован');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('tech-details-close'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
