// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  extractPermalinkTargets,
  fetchPermalinkPreview,
  getPermalinkCacheEpoch,
  resetPermalinkCache,
  usePermalinkCacheEpoch,
  type PermalinkPreviewPost,
} from '../api/permalink';
import type { CoreEvent, MentionInteraction, MmBridge } from '../api/types';
import { MessageBubble } from '../components/feed/MessageBubble';
import { PermalinkPreviewList } from '../components/feed/PermalinkPreviewCard';
import { pluralReplies, ThreadParticipantsStack } from '../components/feed/ThreadParticipantsStack';

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makePreviewPost(overrides: Partial<PermalinkPreviewPost> = {}): PermalinkPreviewPost {
  return {
    id: 'post12345678901234567890ab',
    channel_id: 'ch-eng',
    channel_name: 'engineering',
    channel_display_name: 'Инженерия',
    user_id: 'u-alice',
    author_name: 'Алиса Иванова',
    author_username: 'alice',
    create_at: 1733229240000,
    message: 'Деплой завершён успешно',
    file_ids: [],
    files: [],
    reactions: [],
    ...overrides,
  };
}

let eventListeners: Array<(ev: CoreEvent) => void> = [];
let createObjectUrlSpy: ReturnType<typeof vi.fn>;
let revokeObjectUrlSpy: ReturnType<typeof vi.fn>;
let blobCounter = 0;

function installBridge(
  requestImpl: MmBridge['request'],
  requestBinaryImpl?: MmBridge['requestBinary'],
) {
  eventListeners = [];
  window.mmApi = {
    request: requestImpl,
    requestBinary: requestBinaryImpl,
    status: async () => ({ state: 'ready', port: 3100, pid: 1, dataDir: '/tmp', restarts: 0 }),
    onEvent: (cb) => {
      eventListeners.push(cb);
      return () => { eventListeners = eventListeners.filter((x) => x !== cb); };
    },
  };
}

function emitCoreEvent(ev: CoreEvent) {
  act(() => {
    for (const cb of [...eventListeners]) cb(ev);
  });
}

beforeEach(() => {
  blobCounter = 0;
  createObjectUrlSpy = vi.fn(() => `blob:mock-${++blobCounter}`);
  revokeObjectUrlSpy = vi.fn();
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: createObjectUrlSpy,
    revokeObjectURL: revokeObjectUrlSpy,
  }));
  resetPermalinkCache();
});

afterEach(() => {
  cleanup();
  delete window.mmApi;
  vi.restoreAllMocks();
});

describe('REQ-01: extractPermalinkTargets', () => {
  it('извлекает /pl/<id> и /_redirect/pl/<id>, дедуплицирует, ограничивает 3 и пропускает inline code', () => {
    const text = [
      'См. `https://mm.example.ru/team/pl/code00000000000000000000aa`',
      'Первая https://mm.example.ru/sber/pl/post11111111111111111111aa',
      'Дубликат [пост](https://mm.example.ru/_redirect/pl/post11111111111111111111aa)',
      'Вторая https://mm.example.ru/_redirect/pl/post22222222222222222222bb',
      'Третья [ссылка](https://mm.example.ru/core/pl/post33333333333333333333cc)',
      'Четвёртая https://mm.example.ru/core/pl/post44444444444444444444dd',
    ].join(' ');

    const targets = extractPermalinkTargets(text);
    expect(targets).toEqual([
      { postId: 'post11111111111111111111aa', href: 'https://mm.example.ru/sber/pl/post11111111111111111111aa' },
      { postId: 'post22222222222222222222bb', href: 'https://mm.example.ru/_redirect/pl/post22222222222222222222bb' },
      { postId: 'post33333333333333333333cc', href: 'https://mm.example.ru/core/pl/post33333333333333333333cc' },
    ]);
  });
});

describe('REQ-01: PermalinkPreviewCard + MessageBubble', () => {
  it('рендерит автора, время, тело, миниатюру, файл, реакции и клики без вложенных кнопок', async () => {
    const post = makePreviewPost({
      files: [
        { id: 'img-1', name: 'shot.png', mime_type: 'image/png', size: 120, width: 100, height: 80, is_image: true },
        { id: 'doc-2', name: 'report.pdf', mime_type: 'application/pdf', size: 512, width: 0, height: 0, is_image: false },
      ],
      reactions: [{ emoji_name: '+1', count: 3, me: false }],
    });
    installBridge(
      vi.fn(async (path) => {
        if (path.includes('/preview')) return { ok: true, post };
        return { ok: false };
      }) as MmBridge['request'],
      vi.fn(async (path) => {
        if (path === '/files/img-1/thumbnail') return { ok: true, contentType: 'image/png', base64: PNG_1X1_B64 };
        return { ok: false };
      }),
    );

    const onOpenPostLink = vi.fn();
    const onOpenChannel = vi.fn();
    const mentionContext: MentionInteraction = {
      users: [],
      onSearchMention: vi.fn(),
      onOpenPostLink,
      onOpenChannel,
    };
    const href = `https://mm.example.ru/sber/pl/${post.id}`;
    const { container } = render(
      <MessageBubble
        message={{ id: 'm-1', author: 'Bob', text: `Проверь ${href}`, ts: 1733229240000 }}
        mentionContext={mentionContext}
      />,
    );

    const card = await screen.findByTestId('permalink-preview-card');
    expect(card.textContent).toContain('Алиса Иванова');
    expect(card.textContent).toContain('Деплой завершён успешно');
    expect(card.textContent).toContain('report.pdf');
    expect(screen.getByTestId('permalink-preview-reactions').textContent).toContain('3');

    const thumb = await screen.findByTestId('permalink-preview-thumb');
    expect(thumb.getAttribute('src')).toMatch(/^blob:mock-/);
    expect(container.querySelectorAll('button button')).toHaveLength(0);

    fireEvent.click(screen.getByTestId('permalink-preview-channel'));
    expect(onOpenChannel).toHaveBeenCalledWith('ch-eng');
    expect(onOpenPostLink).not.toHaveBeenCalled();

    fireEvent.click(card);
    expect(onOpenPostLink).toHaveBeenCalledWith(post.id, href);
  });

  it('показывает fallback-бейдж Вложения при files: [] и непустом file_ids', async () => {
    const post = makePreviewPost({
      id: 'postfallback12345678901234',
      files: [],
      file_ids: ['file-a1', 'file-b2'],
    });
    installBridge(
      vi.fn(async () => ({ ok: true, post })) as MmBridge['request'],
      vi.fn(async () => ({ ok: false })),
    );

    render(<PermalinkPreviewList text={`https://mm.example.ru/sber/pl/${post.id}`} />);
    const fallback = await screen.findByTestId('permalink-file-ids-fallback');
    expect(fallback.textContent).toContain('Вложения: 2');
  });

  it('D1:3:1 — сброс эпохи/кэша/blob URL и отбрасывание inflight при mm.session.updated и core.ready', async () => {
    const postOld = makePreviewPost({
      id: 'postepoch11111111111111111',
      author_name: 'Секретный Аккаунт А',
      files: [{ id: 'img-old', name: 'a.png', mime_type: 'image/png', size: 10, width: 1, height: 1, is_image: true }],
    });
    let resolveInflight!: (v: unknown) => void;
    let phase: 'accountA' | 'accountB' = 'accountA';

    installBridge(
      vi.fn((path: string) => {
        if (path.includes('postrace111111111111111111')) {
          return new Promise((r) => { resolveInflight = r; });
        }
        if (phase === 'accountA') return Promise.resolve({ ok: true, post: postOld });
        return Promise.resolve({ ok: false });
      }) as MmBridge['request'],
      vi.fn(async () => ({ ok: true, contentType: 'image/png', base64: PNG_1X1_B64 })),
    );

    function EpochProbe() {
      const epoch = usePermalinkCacheEpoch();
      return (
        <>
          <span data-testid="epoch-val">{epoch}</span>
          <PermalinkPreviewList text={`https://mm.example.ru/sber/pl/${postOld.id}`} />
        </>
      );
    }

    render(<EpochProbe />);
    await screen.findByTestId('permalink-preview-card');
    await screen.findByTestId('permalink-preview-thumb');
    const epochBefore = Number(screen.getByTestId('epoch-val').textContent);

    // Запускаем гоночный inflight-запрос до смены сессии
    const racePromise = fetchPermalinkPreview('postrace111111111111111111');

    phase = 'accountB';
    emitCoreEvent({ type: 'mm.session.updated' });

    await waitFor(() => {
      expect(Number(screen.getByTestId('epoch-val').textContent)).toBe(epochBefore + 1);
      expect(screen.queryByTestId('permalink-preview-card')).toBeNull();
    });
    expect(revokeObjectUrlSpy).toHaveBeenCalled();

    // Разрешаем старый inflight-ответ после смены эпохи — он обязан быть отброшен
    resolveInflight({ ok: true, post: makePreviewPost({ id: 'postrace111111111111111111', author_name: 'Утечка' }) });
    expect(await racePromise).toBeNull();

    const epochMid = getPermalinkCacheEpoch();
    emitCoreEvent({ type: 'core.ready' });
    expect(getPermalinkCacheEpoch()).toBe(epochMid + 1);
  });
});

describe('REQ-05: ThreadParticipantsStack и MessageBubble', () => {
  it('плюрализация RU и стек до 5 уникальных аватарок (size=24) с кликом открытия треда', () => {
    expect(pluralReplies(1)).toBe('ответ');
    expect(pluralReplies(3)).toBe('ответа');
    expect(pluralReplies(5)).toBe('ответов');
    expect(pluralReplies(11)).toBe('ответов');
    expect(pluralReplies(21)).toBe('ответ');

    const onOpenThread = vi.fn();
    const participants = [
      { id: 'u1', name: 'Анна' },
      { id: 'u2', name: 'Борис' },
      { id: 'u1', name: 'Анна дубль' },
      { id: 'u3', name: 'Вера' },
      { id: 'u4', name: 'Глеб' },
      { id: 'u5', name: 'Дарья' },
      { id: 'u6', name: 'Егор лишний' },
    ];
    const { container } = render(
      <ThreadParticipantsStack participants={participants} replyCount={3} onOpenThread={onOpenThread} />,
    );
    expect(container.querySelectorAll('.thread-participants-stack__item')).toHaveLength(5);
    expect(container.querySelectorAll('.avatar--24')).toHaveLength(5);
    const btn = screen.getByTestId('thread-replies-btn');
    expect(btn.textContent).toBe('3 ответа');
    fireEvent.click(btn);
    expect(onOpenThread).toHaveBeenCalledTimes(1);
  });

  it('рендерится в MessageBubble только для корневого поста в channelFeed без channelBadge при reply_count > 0', () => {
    const onOpenThread = vi.fn();
    const baseMsg = {
      id: 'root-1',
      root_id: '',
      author: 'Иван',
      text: 'Стартовый пост треда',
      ts: 1733229240000,
      reply_count: 5,
      thread_participants: [{ id: 'u1', name: 'Анна' }, { id: 'u2', name: 'Борис' }],
    };

    const { rerender } = render(<MessageBubble message={baseMsg} channelFeed onOpenThread={onOpenThread} />);
    expect(screen.getByTestId('thread-participants-row')).toBeTruthy();
    expect(screen.getByTestId('thread-replies-btn').textContent).toBe('5 ответов');

    // Global Feed (channelBadge задан) — не рендерится
    rerender(
      <MessageBubble
        message={baseMsg}
        channelFeed
        channelBadge={{ label: 'general', channelId: 'ch-1' }}
        onOpenThread={onOpenThread}
      />,
    );
    expect(screen.queryByTestId('thread-participants-row')).toBeNull();

    // reply_count === 0 — не рендерится
    rerender(<MessageBubble message={{ ...baseMsg, reply_count: 0 }} channelFeed onOpenThread={onOpenThread} />);
    expect(screen.queryByTestId('thread-participants-row')).toBeNull();
  });
});
