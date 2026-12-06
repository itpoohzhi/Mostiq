import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PassportPanel from '../components/PassportPanel';
import { DotMenu } from '../components/menu/DotMenu';
import { TechDetailsModal, type TechDetailsTarget } from '../components/menu/TechDetailsModal';
import { buildThreadMenuItems, type ThreadMenuItem } from '../components/menu/threadMenuItems';
import { ChannelRowItem } from '../components/nav/ChannelRows';
import { ChannelTreeRow } from '../components/nav/ChannelTreeRow';
import { ThreadList } from '../components/nav/ThreadList';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { popoverManager } from '../components/menu/popoverManager';
import type { ChannelSummary, ExtendedPassport, ThreadSummary } from '../api';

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
    expect(screen.getByTestId('passport-gist')).toBeTruthy();
    // UX-v20: в режиме просмотра нет замка/заголовка, тегов, пунктов и участников.
    for (const id of ['title-lock-hint', 'passport-tags', 'passport-points']) expect(screen.queryByTestId(id)).toBeNull();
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

function ThreadAndChannelHarness() {
  const [target, setTarget] = useState<TechDetailsTarget | null>(null);
  const channel: ChannelSummary = { id: 'ch-55', name: 'ops', display_name: 'Ops', type: 'O', threads_count: 3, unread_count: 0, notify_enabled: 1 };
  const threadItems = buildThreadMenuItems({ threadId: 'th-55', onShowTechDetails: (id) => setTarget({ kind: 'thread', id }) });
  return (
    <div>
      <DotMenu items={threadItems} label="Меню треда" postId="th-55" rowKey="thread-th-55" testId="thread-dot-menu" />
      <ChannelRowItem channel={channel} isDm={false} onSelect={vi.fn()} onShowTechDetails={(ch) => setTarget({ kind: 'channel', id: ch.id, title: ch.display_name })} />
      <TechDetailsModal target={target} onClose={() => setTarget(null)} />
    </div>
  );
}

describe('W17: меню треда и канала + SSE стабильность фокуса DotMenu', () => {
  it('меню треда и канала открывают «Технические сведения» без nested buttons и копируют ID', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ thread_id: 'th-55', channel_id: 'ch-55', post_count: 7, needs_reply: false, index_phase: 'ready' }),
    }));
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    const { container } = render(<ThreadAndChannelHarness />);
    expect(container.querySelectorAll('button button').length).toBe(0);

    fireEvent.click(screen.getByTestId('thread-dot-menu'));
    fireEvent.click(screen.getByTestId('menu-item-thread-tech-details'));
    const threadDialog = await screen.findByRole('dialog');
    expect(threadDialog.querySelectorAll('button button').length).toBe(0);
    await waitFor(() => expect(screen.getByTestId('tech-details-body').textContent).toContain('thread_id: th-55'));
    fireEvent.click(screen.getByTestId('tech-details-close'));

    fireEvent.click(screen.getByTestId('channel-dot-menu-ch-55'));
    fireEvent.click(screen.getByTestId('menu-item-channel-tech-details'));
    const chDialog = await screen.findByRole('dialog');
    expect(chDialog.querySelectorAll('button button').length).toBe(0);
    await waitFor(() => expect(screen.getByTestId('tech-details-body').textContent).toContain('channel_id: ch-55'));

    const onNotice = vi.fn();
    const fallbackItems = buildThreadMenuItems({ threadId: 'th-99', onNotice });
    (fallbackItems.find((i) => i.id === 'copy-thread-id') as ThreadMenuItem | undefined)?.onSelect?.();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('th-99'));
    (fallbackItems.find((i) => i.id === 'thread-tech-details') as ThreadMenuItem | undefined)?.onSelect?.();
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith(expect.stringContaining('Постов:')));
  });

  it('не сбрасывает open, menuId и фокус за 100 SSE-обновлений для того же postId/rowKey', () => {
    const makeItems = (tick: number) => buildThreadMenuItems({ threadId: 'th-sse', status: tick % 2 === 0 ? 'inbox' : 'done' });
    const view = render(<DotMenu items={makeItems(0)} label="Меню SSE" postId="th-sse" rowKey="topic-th-sse" testId="sse-dot-menu" />);
    const trigger = screen.getByTestId('sse-dot-menu');
    fireEvent.click(trigger);
    const initialMenuId = trigger.getAttribute('aria-controls');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(initialMenuId).toBeTruthy();

    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    const focusedBefore = document.activeElement;
    expect(focusedBefore?.getAttribute('data-menu-item-id')).toBe('answered');

    for (let tick = 1; tick <= 100; tick += 1) {
      view.rerender(<DotMenu items={makeItems(tick)} label={`Меню SSE #${tick}`} postId="th-sse" rowKey="topic-th-sse" testId="sse-dot-menu" />);
    }

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(initialMenuId);
    expect(screen.getByRole('menu').id).toBe(initialMenuId);
    expect(document.activeElement).toBe(focusedBefore);
  });
});

describe('W21: ChannelTreeRow, ThreadList и ThreadRow (REQ-03 и REQ-01)', () => {
  it('ChannelTreeRow переиспользует buildChannelMenuItems и прокидывает onShowTechDetails(channel)', () => {
    const channel: ChannelSummary = {
      id: 'ch-tree-1', name: 'alerts', display_name: 'Alerts', type: 'P', threads_count: 4, unread_count: 2, notify_enabled: 1,
    };
    const onShowTechDetails = vi.fn();
    const { container } = render(
      <ChannelTreeRow channel={channel} mmUrl="https://mm.example.com" onSelect={vi.fn()} onShowTechDetails={onShowTechDetails} />,
    );
    expect(container.querySelectorAll('button button')).toHaveLength(0);

    fireEvent.click(screen.getByTestId('channel-dot-menu-ch-tree-1'));
    expect(screen.getByTestId('menu-item-copy-channel-id')).toBeTruthy();
    fireEvent.click(screen.getByTestId('menu-item-channel-tech-details'));
    expect(onShowTechDetails).toHaveBeenCalledTimes(1);
    expect(onShowTechDetails).toHaveBeenCalledWith(channel);
  });

  it('ThreadList прокидывает onShowTechDetails(thread) в ThreadRowItem и открывает меню без nested buttons', () => {
    const thread: ThreadSummary = {
      id: 'th-list-1', title: 'Инцидент в проде', channel_name: 'ops', status: 'needs_reply', needs_reply: true,
    };
    const onShowTechDetails = vi.fn();
    const { container } = render(
      <ThreadList threads={[thread]} selectedId={null} onSelect={vi.fn()} onShowTechDetails={onShowTechDetails} />,
    );
    expect(container.querySelectorAll('button button')).toHaveLength(0);

    fireEvent.click(screen.getByTestId('thread-dot-menu-th-list-1'));
    fireEvent.click(screen.getByTestId('menu-item-thread-tech-details'));
    expect(onShowTechDetails).toHaveBeenCalledTimes(1);
    expect(onShowTechDetails).toHaveBeenCalledWith(thread);
  });

  it('ThreadRowItem при needs_reply === false никогда не рендерит pill «Нужен ответ» / «Требует ответа»', () => {
    const hiddenByFlag: ThreadSummary = {
      id: 'th-no-pill-1', title: 'Старый тред', channel_name: 'dev',
      status: 'needs_reply', needs_reply: false, needs_reply_code: 'mention', needs_reply_reason: 'Пинг @вы',
    };
    const waitingHidden: ThreadSummary = {
      id: 'th-no-pill-2', title: 'Ожидающий', channel_name: 'dev', status: 'waiting', needs_reply: false,
    };
    const activeNeed: ThreadSummary = {
      id: 'th-need-1', title: 'Срочный вопрос', channel_name: 'dev', status: 'needs_reply', needs_reply: true,
    };
    const { container, rerender } = render(<ThreadRowItem thread={hiddenByFlag} selected={false} onSelect={vi.fn()} />);
    expect(container.querySelector('.reply-pill.wait')).toBeNull();

    rerender(<ThreadRowItem thread={waitingHidden} selected={false} onSelect={vi.fn()} />);
    expect(container.querySelector('.reply-pill.wait')).toBeNull();

    rerender(<ThreadRowItem thread={activeNeed} selected={false} onSelect={vi.fn()} />);
    expect(container.querySelector('.reply-pill.wait')?.textContent).toContain('Требует ответа');
  });
});
