// C7.4: контракт payload треда — root_id / reply_to_* / file_ids / props /
// me_user_id и 3-состояния is_me проходят через fetchThread/normalizeMessage.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { explainThread, fetchThread } from '../api/threads';
import type { ThreadMessage } from '../api/types';
import { installMockBridge } from './mm-bridge-mock';

const RAW_PROPS = {
  reply_to_post_id: 'p0',
  root_id: 'r1',
  permalink: 'https://evil.example',
};

function rawMessage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'p1',
    user_id: 'u2',
    author: 'Иван',
    text: 'Сборка упала',
    ts: 1000,
    root_id: 'r1',
    reply_to_post_id: 'p0',
    reply_to_author: 'Анна',
    reply_to_excerpt: 'Стенд свободен',
    reply_to_missing: false,
    file_ids: ['f1', 'f2'],
    props: { ...RAW_PROPS },
    is_me: null,
    ...overrides,
  };
}

function triStateMessages(): ThreadMessage[] {
  return [
    { id: 'a', author: 'Иван', text: 'чужое', ts: 1, user_id: 'u2', is_me: false },
    { id: 'b', author: 'Я', text: 'моё', ts: 2, user_id: 'u-me', is_me: true },
    { id: 'c', author: 'Бот', text: 'неизвестно', ts: 3, user_id: 'u3', is_me: null },
  ];
}

// HTTP-путь Core (без window.mmApi): клиент шлёт GET /api/v1<path> через fetch.
function stubHttpCore(payload: unknown) {
  const fetchMock = vi.fn(async (_url: string, _init?: { method?: string }) => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(payload),
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete window.mmApi;
});

describe('C7.4 threads payload contract', () => {
  it('сохраняет root_id, reply_to_*, file_ids, props, me_user_id и is_me === null', async () => {
    const fetchMock = stubHttpCore({
      id: 't1',
      me_user_id: 'u1',
      messages: [rawMessage()],
    });

    const detail = await fetchThread('t1');
    const msg = detail.messages[0];

    expect(detail.me_user_id).toBe('u1');
    expect(msg.root_id).toBe('r1');
    expect(msg.reply_to_post_id).toBe('p0');
    expect(msg.reply_to_author).toBe('Анна');
    expect(msg.reply_to_excerpt).toBe('Стенд свободен');
    expect(msg.reply_to_missing).toBe(false);
    expect(msg.file_ids).toEqual(['f1', 'f2']);
    expect(msg.props).toEqual(RAW_PROPS);
    expect(msg.props?.permalink).toBe('https://evil.example');
    expect(msg.is_me).toBeNull();

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe('/api/v1/threads/t1');
    expect(fetchMock.mock.calls[0][1]?.method).toBe('GET');
  });

  it('не теряет новые поля при пагинации (limit/before_seq)', async () => {
    const fetchMock = stubHttpCore({
      id: 't1',
      me_user_id: 'u1',
      messages: [rawMessage({ id: 'p2', is_me: true, user_id: 'u1' })],
    });

    const detail = await fetchThread('t1', { limit: 50, beforeSeq: 7 });
    const msg = detail.messages[0];

    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/v1/threads/t1?limit=50&before_seq=7');
    expect(detail.me_user_id).toBe('u1');
    expect(msg.root_id).toBe('r1');
    expect(msg.file_ids).toEqual(['f1', 'f2']);
    expect(msg.props).toEqual(RAW_PROPS);
    expect(msg.is_me).toBe(true);
  });

  it('payload старого ядра (без root_id/file_ids/me_user_id) не падает', async () => {
    stubHttpCore({
      id: 't1',
      messages: [{ id: 'p1', message: 'легаси', create_at: 42, user_id: 'u2' }],
    });

    const detail = await fetchThread('t1');
    const msg = detail.messages[0];

    expect(detail.me_user_id).toBeNull();
    expect(msg.text).toBe('легаси');
    expect(msg.ts).toBe(42);
    expect(msg.root_id).toBeUndefined();
    expect(msg.file_ids).toBeUndefined();
    expect(msg.props).toBeUndefined();
    expect(msg.reply_to_post_id).toBeUndefined();
    expect(msg.is_me).toBeNull();
  });

  it('легаси-эвристика user_id === "me" даёт is_me === true', async () => {
    stubHttpCore({ id: 't1', messages: [{ id: 'p1', text: 'моё', ts: 1, user_id: 'me' }] });
    const detail = await fetchThread('t1');
    expect(detail.messages[0].is_me).toBe(true);
  });

  it('installMockBridge: отдаёт me_user_id и 3-состояния is_me', async () => {
    const mock = installMockBridge();
    mock.state.messages = triStateMessages();

    const detail = await fetchThread('t1');

    expect(detail.me_user_id).toBe(mock.state.me.id);
    expect(detail.me_user_id).toBe('u-me');
    expect(detail.messages.map((m) => m.is_me)).toEqual([false, true, null]);
  });

  it('HTTP-путь без IPC отдаёт те же me_user_id и is_me, что и мок-мост', async () => {
    const mock = installMockBridge();
    mock.state.messages = triStateMessages();
    const viaBridge = await fetchThread('t1');

    delete window.mmApi;
    const fetchMock = stubHttpCore({
      id: 't1',
      messages: mock.state.messages,
      passport: mock.state.passport,
      last_is_me: false,
      me_user_id: mock.state.me.id,
    });
    const viaHttp = await fetchThread('t1');

    expect(fetchMock.mock.calls[0][1]?.method).toBe('GET');
    expect(viaHttp.me_user_id).toBe(viaBridge.me_user_id);
    expect(viaHttp.messages.map((m) => m.is_me)).toEqual([false, true, null]);
    expect(viaHttp.messages).toEqual(viaBridge.messages);
    expect(viaHttp.last_is_me).toBe(viaBridge.last_is_me);
  });

  it('передаёт focus_post_id, after_seq и прокидывает focus_found/has_more_after/sync_incomplete', async () => {
    const fetchMock = stubHttpCore({
      id: 't1',
      me_user_id: 'u1',
      focus_post_id: 'p50',
      focus_found: true,
      has_more_before: true,
      has_more_after: true,
      oldest_seq: 1,
      newest_seq: 200,
      partial_window: true,
      sync_incomplete: true,
      messages: [rawMessage({ id: 'p50', seq: 50 })],
    });
    const detail = await fetchThread('t1', { limit: 200, focusPostId: 'p50', afterSeq: 40 });
    expect(String(fetchMock.mock.calls[0][0])).toBe('/api/v1/threads/t1?limit=200&after_seq=40&focus_post_id=p50');
    expect(detail.focus_post_id).toBe('p50');
    expect(detail.focus_found).toBe(true);
    expect(detail.has_more_before).toBe(true);
    expect(detail.has_more_after).toBe(true);
    expect(detail.partial_window).toBe(true);
    expect(detail.sync_incomplete).toBe(true);
  });

  it('нормализует Core payload /explain с объектом decision и notification_decision.steps', async () => {
    stubHttpCore({
      thread_id: 'p-deep-1',
      why_hidden: 'Видно: подходящих правил нет',
      decision: { hidden: false, reason: 'Видно: подходящих правил нет' },
      notification_decision: {
        steps: [
          { step: 0, name: 'mention_override', matched: false },
          { step: 1, name: 'anti_noise_mute', matched: true, scope: 'channel', rule_id: 'r1' },
        ],
      },
    });
    const res = await explainThread('p-deep-1');
    expect(res.thread_id).toBe('p-deep-1');
    expect(res.decision).toBe('allow');
    expect(res.reason).toBe('Видно: подходящих правил нет');
    expect(res.trace).toEqual([
      { step: 'mention_override', scope: undefined, matched: false },
      { step: 'anti_noise_mute', scope: 'channel', matched: true, detail: 'r1' },
    ]);
  });
});
