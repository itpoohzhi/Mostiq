// @vitest-environment jsdom
// UX-v19 REQ-05: UI без «бумеранга» непрочитанных — viewedGuard, readState, ChannelFeedPanel, ChannelBrowser, useThreadSession.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MmBridge, RequestOptions, ThreadSummary } from '../api';
import { forgetChannelView, markChannelViewed, markChannelViewedOnce, markThreadViewed, resetChannelViewDedupe } from '../api/readState';
import ChannelBrowser from '../components/ChannelBrowser';
import { ChannelFeedPanel } from '../components/ChannelFeedPanel';
import { READ_STATE_EVENTS } from '../hooks/useMarkViewed';
import { useThreadSession } from '../hooks/useThreadSession';
import { createViewedGuard } from '../hooks/viewedGuard';
import { resetActiveTeamStoreForTests } from '../lib/activeTeam';
import { THREADS_FIXTURE } from './helpers/ux-v6-fixtures';

const th = (id: string, extra: Partial<ThreadSummary> = {}): ThreadSummary => ({ id, title: id, unread: 2, unread_count: 2, channel_id: 'ch-x', ...extra });
const READY = { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 } as const;

function installBridge(request: (path: string, init?: RequestOptions) => unknown, listeners: Array<(e: unknown) => void> = []) {
  const req = vi.fn(async (path: string, init?: RequestOptions) => request(path, init));
  window.mmApi = {
    request: req as unknown as MmBridge['request'],
    status: async () => READY,
    onEvent(cb: (e: never) => void) { listeners.push(cb as (e: unknown) => void); return () => {}; },
  } as unknown as MmBridge;
  return req;
}
const callsTo = (req: ReturnType<typeof installBridge>, path: string) => req.mock.calls.filter(([p]) => p === path);

beforeEach(() => { resetChannelViewDedupe(); resetActiveTeamStoreForTests(''); });
afterEach(() => { cleanup(); delete window.mmApi; vi.restoreAllMocks(); });

describe('viewedGuard: in-flight ответ не воскрешает unread просмотренного', () => {
  it('просмотр ПОСЛЕ старта запроса гасит unread; запрос, стартовавший ПОСЛЕ просмотра, отдаёт серверную правду', () => {
    const guard = createViewedGuard();
    const list = [th('a'), th('b')];
    const staleReq = guard.nextRequest();
    guard.markThread('a');
    const stale = guard.apply(list, staleReq);
    expect(stale.map((t) => t.unread)).toEqual([0, 2]);
    guard.settle('a');
    const freshReq = guard.nextRequest();
    expect(guard.apply(list, freshReq).map((t) => t.unread)).toEqual([2, 2]);
    expect(guard.has('a')).toBe(false);
  });

  it('ЛС (RC-1): просмотр одного треда гасит все треды канала; drop при ошибке POST возвращает серверное состояние', () => {
    const guard = createViewedGuard();
    const list = [th('d1', { channel_id: 'dm', is_dm: true }), th('d2', { channel_id: 'dm', is_dm: true }), th('o', { channel_id: 'other' })];
    guard.markThread('d1', 'dm', true);
    expect(guard.apply(list, 0).map((t) => t.unread)).toEqual([0, 0, 2]);
    guard.drop('d1');
    expect(guard.apply(list, 0).map((t) => t.unread)).toEqual([2, 2, 2]);
    guard.markChannel('other');
    expect(guard.apply(list, 0).map((t) => t.unread_count)).toEqual([2, 2, 0]);
    expect(guard.apply([th('z', { unread: 0, unread_count: 0 })], 0)).toHaveLength(1);
  });
});

describe('readState: обёртки POST /view и дедупликация визита канала', () => {
  it('markThreadViewed/markChannelViewed шлют POST с кодированием id и up_to', async () => {
    const req = installBridge(() => ({ ok: true }));
    await markThreadViewed('a/b', 99);
    await markChannelViewed('c 1');
    expect(req.mock.calls.map(([p, i]) => `${i?.method} ${p}`)).toEqual(['POST /threads/a%2Fb/view', 'POST /channels/c%201/view']);
    expect(req.mock.calls[0][1]?.body).toEqual({ up_to: 99 });
    expect(await markThreadViewed('  ')).toBeNull();
  });

  it('markChannelViewedOnce склеивает повторные вызовы в окне; forget открывает новый визит', async () => {
    const req = installBridge(() => ({ ok: true }));
    await Promise.all([markChannelViewedOnce('c1'), markChannelViewedOnce('c1')]);
    await markChannelViewedOnce('c1');
    expect(callsTo(req, '/channels/c1/view')).toHaveLength(1);
    forgetChannelView('c1');
    await markChannelViewedOnce('c1');
    expect(callsTo(req, '/channels/c1/view')).toHaveLength(2);
  });

  it('ошибка POST не бросает и снимает дедуп, чтобы повторить', async () => {
    let fail = true;
    const req = installBridge(() => { if (fail) throw new Error('boom'); return { ok: true }; });
    expect(await markChannelViewedOnce('c1')).toBeNull();
    fail = false;
    expect(await markChannelViewedOnce('c1')).toEqual({ ok: true });
    expect(callsTo(req, '/channels/c1/view')).toHaveLength(2);
  });

  it('READ_STATE_EVENTS включает channels.updated и threads.updated', () => {
    expect(READ_STATE_EVENTS.has('channels.updated') && READ_STATE_EVENTS.has('threads.updated')).toBe(true);
  });
});

describe('ChannelFeedPanel / ChannelBrowser', () => {
  it('открытие ленты канала/ЛС шлёт ровно один POST /channels/:id/view на визит', async () => {
    const req = installBridge((p) => (p.startsWith('/channels/ch-9/posts') ? { channel_id: 'ch-9', posts: [], has_more_before: false } : {}));
    const channel = { id: 'ch-9', type: 'D', name: 'u1__u2', display_name: 'Анна', threads_count: 0, unread_count: 4 };
    const { rerender } = render(<ChannelFeedPanel channel={channel} meUserId="u1" />);
    await waitFor(() => expect(callsTo(req, '/channels/ch-9/view')).toHaveLength(1));
    rerender(<ChannelFeedPanel channel={{ ...channel, unread_count: 0 }} meUserId="u1" />);
    await act(async () => {});
    expect(callsTo(req, '/channels/ch-9/view')).toHaveLength(1);
  });

  it('SSE channels.updated / threads.updated перезагружают список каналов (бейджи без бумеранга)', async () => {
    const listeners: Array<(e: unknown) => void> = [];
    const req = installBridge((p) => (p.startsWith('/channels') && !p.includes('/view') && !p.includes('/threads')
      ? { channels: [{ id: 'c1', type: 'O', name: 'general', display_name: 'Общий', threads_count: 0, unread_count: 3 }] } : { threads: [] }), listeners);
    render(<ChannelBrowser selectedThreadId={null} onSelectThread={vi.fn()} />);
    await screen.findByText('Общий');
    const channelLoads = () => req.mock.calls.filter(([p]) => p.startsWith('/channels') && !p.includes('/view') && !p.includes('/threads')).length;
    const before = channelLoads();
    act(() => { for (const cb of listeners) cb({ type: 'channels.updated', channel_id: 'c1' }); });
    await waitFor(() => expect(channelLoads()).toBeGreaterThan(before), { timeout: 3000 });
  });
});

function Harness() {
  const s = useThreadSession();
  return (
    <div>
      <span data-testid="selected">{String(s.selectedId)}</span>
      <button type="button" data-testid="reload" onClick={s.reload} />
      <button type="button" data-testid="to-unreads" onClick={() => { s.setTab('threads'); s.setCrtTab('unreads'); }} />
      {s.threads.map((t) => <button key={t.id} type="button" data-testid={`pick-${t.id}`} onClick={() => s.selectThread(t.id)}>{`${t.id}:${t.unread}`}</button>)}
    </div>
  );
}

describe('useThreadSession: pendingViewed guard и unreads', () => {
  it('устаревший in-flight GET /inbox не возвращает unread > 0 для только что просмотренного треда', async () => {
    let inbox = 0;
    let release: () => void = () => {};
    installBridge((path, init) => {
      if (path.startsWith('/inbox')) {
        inbox += 1;
        if (inbox === 2) return new Promise((resolve) => { release = () => resolve({ threads: THREADS_FIXTURE, generated_at: 2 }); });
        return { threads: THREADS_FIXTURE, generated_at: 1 };
      }
      if (path === '/threads/th-1/view' && init?.method === 'POST') return { ok: true };
      if (path.startsWith('/threads/th-1')) return { id: 'th-1', messages: [], passport: { thread_id: 'th-1', title: 'T', status: 'open', gist: '', pains: [] } };
      return {};
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByTestId('pick-th-1').textContent).toBe('th-1:3'));
    fireEvent.click(screen.getByTestId('reload'));
    await waitFor(() => expect(inbox).toBe(2));
    await act(async () => { fireEvent.click(screen.getByTestId('pick-th-1')); });
    expect(screen.getByTestId('pick-th-1').textContent).toBe('th-1:0');
    await act(async () => { release(); });
    expect(screen.getByTestId('pick-th-1').textContent).toBe('th-1:0');
    expect(screen.getByTestId('pick-th-2').textContent).toBe('th-2:1');
  });

  it('в «Непрочитанных» выбор не уходит от читаемого треда, когда он пропал из списка', async () => {
    let viewed = false;
    installBridge((path, init) => {
      if (path.startsWith('/inbox') && path.includes('crt_tab=unreads')) return { threads: viewed ? [THREADS_FIXTURE[1]] : THREADS_FIXTURE, generated_at: 1 };
      if (path.startsWith('/inbox')) return { threads: [], generated_at: 1 };
      if (path === '/threads/th-1/view' && init?.method === 'POST') { viewed = true; return { ok: true }; }
      if (path.startsWith('/threads/')) return { id: path.split('/')[2].split('?')[0], messages: [], passport: { thread_id: 'x', title: 'T', status: 'open', gist: '', pains: [] } };
      return {};
    });
    render(<Harness />);
    fireEvent.click(screen.getByTestId('to-unreads'));
    await waitFor(() => expect(screen.getByTestId('selected').textContent).toBe('th-1'));
    await act(async () => { fireEvent.click(screen.getByTestId('pick-th-1')); });
    await waitFor(() => expect(viewed).toBe(true));
    fireEvent.click(screen.getByTestId('reload'));
    await waitFor(() => expect(screen.queryByTestId('pick-th-1')).toBeNull());
    expect(screen.getByTestId('selected').textContent).toBe('th-1');
  });
});
