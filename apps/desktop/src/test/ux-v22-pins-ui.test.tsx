import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../api/client';
import { fetchChannelThreads } from '../api/threads';
import { isUiPinned, getUiPinnedAt } from '../api/pinTypes';
import { listPins, pinEntity, unpinEntity } from '../api/pins';
import { parseThreadsPage, isPinChangedEvent, PIN_REFRESH_SSE_EVENTS } from '../hooks/threadSessionHelpers';
import { buildTreeRows } from '../components/nav/ChannelTree';
import { ChannelTreeRow } from '../components/nav/ChannelTreeRow';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { TopicRowItem } from '../components/nav/TopicRow';
import { buildChannelMenuItems } from '../components/nav/ChannelRows';
import { buildThreadMenuItems } from '../components/menu/threadMenuItems';
import { sortChannelsAlphabetically } from '../components/nav/channelSort';
import type { ChannelSummary, ThreadSummary } from '../api';
import type { PinnedFields } from '../api/pinTypes';

vi.mock('../api/client', () => ({ apiFetch: vi.fn().mockResolvedValue({ ok: true }) }));
beforeEach(() => { vi.mocked(apiFetch).mockResolvedValue({ ok: true }); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const channel = (id: string, name: string, at?: number): ChannelSummary & PinnedFields => ({
  id, name, display_name: name, type: 'O', threads_count: 2, unread_count: 0, ui_pinned: at !== undefined, ui_pinned_at: at ?? null,
});
const thread: ThreadSummary & PinnedFields = { id: 't1', title: 'Задача', channel_id: 'c1', ui_pinned: true, ui_pinned_at: 4 };

describe('UX-v22 закрепления', () => {
  it('клиент использует только локальные pins endpoints', async () => {
    await listPins('thread'); await pinEntity('channel', 'c1'); await unpinEntity('thread', 'a/b');
    expect(apiFetch).toHaveBeenNthCalledWith(1, '/pins?entityType=thread');
    expect(apiFetch).toHaveBeenNthCalledWith(2, '/pins', { method: 'POST', body: { entityType: 'channel', entityId: 'c1' } });
    expect(apiFetch).toHaveBeenNthCalledWith(3, '/pins/thread/a%2Fb', { method: 'DELETE' });
  });
  it('совместимые поля не принимают ToDo pinned за закрепление', () => {
    expect(isUiPinned({ pinned: true })).toBe(false);
    expect(isUiPinned({ isPinned: true })).toBe(true);
    expect(getUiPinnedAt({ ui_pinned_at: 0 })).toBe(0);
    expect(getUiPinnedAt({ ui_pinned_at: NaN })).toBeNull();
  });
  it('нормализация inbox и топиков сохраняет отдельные поля', async () => {
    expect(parseThreadsPage({ items: [thread] }, 'crt').threads[0]).toMatchObject({ ui_pinned: true, ui_pinned_at: 4, pinned: false });
    vi.mocked(apiFetch).mockResolvedValueOnce({ threads: [thread] });
    expect((await fetchChannelThreads('c1')).threads[0]).toMatchObject({ ui_pinned: true, ui_pinned_at: 4 });
    expect(PIN_REFRESH_SSE_EVENTS).toContain('pins.changed');
    expect(isPinChangedEvent('pins.changed')).toBe(true);
    expect(isPinChangedEvent('todo.changed')).toBe(false);
  });
  it('каналы: pinned_at/id перед алфавитом и только внутри категории', () => {
    const channels = [channel('z', 'А'), channel('b', 'Я', 1), channel('a', 'Ю', 1), channel('x', 'Б', 0)];
    expect(sortChannelsAlphabetically(channels).map((c) => c.id)).toEqual(['x', 'a', 'b', 'z']);
    const rows = buildTreeRows(channels, [
      { id: 'one', team_id: '', display_name: 'Один', type: 'custom', sort_order: 0, collapsed: false, channel_ids: ['z', 'b'] },
      { id: 'two', team_id: '', display_name: 'Два', type: 'custom', sort_order: 1, collapsed: false, channel_ids: ['a', 'x'] },
    ], {});
    expect(rows.filter((r) => r.kind === 'channel').map((r) => r.channel.id)).toEqual(['b', 'z', 'x', 'a']);
  });
  it('первый пункт меню канала закрепляет и обновляет список', async () => {
    const reload = vi.fn(), notice = vi.fn();
    const item = buildChannelMenuItems(channel('c1', 'Канал'), true, '', vi.fn(), notice, undefined, { onReload: reload })[0];
    expect(item).toMatchObject({ id: 'channel-pin-toggle', testId: 'channel-menu-pin', label: 'Закрепить' });
    if ('onSelect' in item) item.onSelect?.();
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(apiFetch).toHaveBeenCalledWith('/pins', { method: 'POST', body: { entityType: 'channel', entityId: 'c1' } });
    expect(notice).toHaveBeenCalledWith('Канал закреплён');
  });
  it('пункт открепления канала вызывает DELETE', async () => {
    const reload = vi.fn();
    const item = buildChannelMenuItems(channel('c1', 'Канал', 2), true, '', vi.fn(), vi.fn(), undefined, { onReload: reload })[0];
    expect(item).toMatchObject({ label: 'Открепить' });
    if ('onSelect' in item) item.onSelect?.();
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(apiFetch).toHaveBeenCalledWith('/pins/channel/c1', { method: 'DELETE' });
  });
  it('закрепление треда отделено от ToDo и показывает нужное действие', async () => {
    const reload = vi.fn(), notice = vi.fn();
    const menu = buildThreadMenuItems({ threadId: 't1', pinned: true, uiPinned: false, onReload: reload, onNotice: notice });
    expect(menu.find((m) => m.id === 'pin-toggle')).toMatchObject({ testId: 'thread-menu-todo', label: 'Убрать из ToDo' });
    const item = menu.find((m) => m.id === 'thread-ui-pin-toggle');
    expect(item).toMatchObject({ label: 'Закрепить', testId: 'thread-menu-pin' });
    if (item && 'onSelect' in item) item.onSelect?.();
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(notice).toHaveBeenCalledWith('Тред закреплён');
    expect(buildThreadMenuItems({ threadId: 't1', uiPinned: true }).find((m) => m.id === 'thread-ui-pin-toggle')).toMatchObject({ label: 'Открепить' });
  });
  it('индикаторы видны на канале, треде и топике', () => {
    render(<ChannelTreeRow channel={channel('c1', 'Канал', 2)} onSelect={vi.fn()} />);
    render(<ThreadRowItem thread={thread} selected={false} onSelect={vi.fn()} />);
    render(<TopicRowItem topic={thread} selected={false} onSelect={vi.fn()} />);
    expect(screen.getByTestId('channel-pin-badge').getAttribute('title')).toBe('Закреплено');
    expect(screen.getAllByTestId('thread-pin-badge')).toHaveLength(2);
  });
  it('ToDo не показывает индикатор закрепления', () => {
    render(<ThreadRowItem thread={{ id: 't2', title: 'ToDo', pinned: true }} selected={false} onSelect={vi.fn()} />);
    expect(screen.queryByTestId('thread-pin-badge')).toBeNull();
  });
  it('ошибка закрепления сообщает пользователю и не перезагружает список', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error('offline'));
    const reload = vi.fn(), notice = vi.fn();
    const item = buildThreadMenuItems({ threadId: 't1', onReload: reload, onNotice: notice }).find((m) => m.id === 'thread-ui-pin-toggle')!;
    if ('onSelect' in item) item.onSelect?.();
    await waitFor(() => expect(notice).toHaveBeenCalledWith('Не удалось изменить закрепление треда'));
    expect(reload).not.toHaveBeenCalled();
  });
});
