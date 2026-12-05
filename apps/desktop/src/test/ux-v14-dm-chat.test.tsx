// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CoreEvent, MmBridge } from '../api';
import { displayPeerName, displayThreadTitle } from '../lib/displayLabel';
import { TopicRowItem } from '../components/nav/TopicRow';
import SidePanel from '../components/SidePanel';
import SettingsModal from '../components/settings/SettingsModal';
import ThreadChatPanel from '../components/ThreadChatPanel';
import ChannelBrowser from '../components/ChannelBrowser';
import { fetchPresenceMe, markChannelViewed, setCustomStatus } from '../api/threads';

const session = { session_id: 's1', scope_kind: 'thread', scope_id: 't1', channel_id: 'c1', generation: 1, compacted_through_seq: 0, summary_text: '', created_at: 1, updated_at: 1 };
const turn = { turn_id: 'turn1', session_id: 's1', status: 'running', steps: [] };
function bridge(handler: (path: string, init?: { method?: string; body?: unknown }) => unknown) {
  const listeners = new Set<(ev: CoreEvent) => void>();
  const request = vi.fn(async (path, init) => handler(path, init));
  window.mmApi = { request, status: async () => ({ state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 }), onEvent: (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; } } as MmBridge;
  return { request, emit: (ev: unknown) => act(() => listeners.forEach((fn) => fn(ev as CoreEvent))) };
}
afterEach(() => { cleanup(); delete window.mmApi; window.localStorage?.clear(); vi.restoreAllMocks(); });

it.each(['Личные сообщения', 'Личная переписка'])('DM: %s не заменяет собеседника и его аватар', (placeholder) => {
  bridge(() => ({}));
  render(<TopicRowItem topic={{ id: 't1', title: placeholder, passport_title: placeholder, is_dm: true, peer_name: 'Анна Иванова', author_name: 'me' }} selected={false} onSelect={vi.fn()} />);
  expect(screen.getByTestId('channel-topic-t1').title).toBe('Личная переписка с Анна Иванова');
  expect(screen.getByTestId('channel-topic-t1').querySelector('[title="Анна Иванова"]')).toBeTruthy();
  expect(displayPeerName(placeholder)).toBe('');
  expect(displayThreadTitle({ is_dm: true, title: placeholder })).toBe('Личная переписка');
});

it('вкладка чата открыта даже в низком окне; настройки вынесены', async () => {
  bridge(() => ({ session, messages: [] }));
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(400);
  render(<SidePanel activeTab="chat" onTabChange={vi.fn()} passport={null} enriching={false} onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId="t1" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable />);
  expect(screen.getAllByRole('tab').map((el) => el.textContent)).toEqual(['Паспорт', 'Чат с моделью']);
  expect(screen.getByTestId('thread-chat-toggle').getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByTestId('settings-panel')).toBeNull();
  await screen.findByTestId('chat-messages');
});

it('модалка: портал, Escape, фон, кнопка закрытия', () => {
  bridge(() => ({ channels: [], models: [], settings: {} }));
  const close = vi.fn();
  const props = { onClose: close, threadId: null, channelId: null, channelName: '' };
  const view = render(<SettingsModal {...props} open={false} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  view.rerender(<SettingsModal {...props} open />);
  expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
  expect(view.container.querySelector('[role="dialog"]')).toBeNull();
  fireEvent.click(screen.getByRole('dialog'));
  expect(close).not.toHaveBeenCalled();
  fireEvent.keyDown(document, { key: 'Escape' });
  fireEvent.click(screen.getByTestId('settings-modal-overlay'));
  fireEvent.click(screen.getByTestId('settings-modal-close'));
  expect(close).toHaveBeenCalledTimes(3);
  view.rerender(<SettingsModal {...props} open={false} />);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('асинхронный POST, живые ходы SSE, фильтрация чужих событий и сохранённый ответ', async () => {
  let sent = false, done = false;
  const user = { id: 1, session_id: 's1', generation: 1, seq: 1, role: 'user', content: 'Найди решение', created_at: 1 };
  const { request, emit } = bridge((_path, init) => {
    if (init?.method === 'POST') { sent = true; return { accepted: true, turn_id: 'turn1', session, user_message: user, active_turn: turn }; }
    return { session, active_turn: sent ? { ...turn, status: done ? 'done' : 'running' } : null, messages: sent ? [user, ...(done ? [{ ...user, id: 2, seq: 2, role: 'assistant', content: 'Решение найдено' }] : [])] : [] };
  });
  render(<ThreadChatPanel scopeKind="thread" scopeId="t1" defaultOpen />);
  await waitFor(() => expect(request).toHaveBeenCalled());
  fireEvent.change(screen.getByTestId('chat-input'), { target: { value: 'Найди решение' } });
  fireEvent.click(screen.getByTestId('chat-send-btn'));
  await screen.findByTestId('chat-thinking');
  expect(request).toHaveBeenCalledWith('/chat/sessions/thread/t1/messages?async=1', expect.objectContaining({ method: 'POST' }));
  expect(screen.getByTestId('chat-msg-user').textContent).toContain('Найди решение');
  const event = (step: unknown) => ({ type: 'chat.updated', session_id: 's1', turn_id: 'turn1', step });
  emit({ ...event({ type: 'error' }), turn_id: 'foreign' });
  expect(screen.getByTestId('chat-thinking')).toBeTruthy();
  emit(event({ type: 'thinking', step: 1 }));
  emit(event({ type: 'tool_call', step: 1, tool: 'search_local_posts', args: { query: 'решение' } }));
  emit(event({ type: 'tool_result', step: 1, result: { found: 3 } }));
  fireEvent.click(screen.getByRole('button', { name: /Показать ходы/ }));
  expect(screen.getByTestId('chat-steps').textContent).toContain('search_local_posts');
  expect(screen.getByTestId('chat-steps').textContent).toContain('found');
  fireEvent.click(screen.getByRole('button', { name: /Скрыть ходы/ }));
  done = true; emit(event({ type: 'done' }));
  await screen.findByText('Решение найдено');
  expect(screen.queryByTestId('chat-thinking')).toBeNull();
});

it('канал помечается просмотренным при открытии и возврате', async () => {
  const reload = vi.fn();
  const { request } = bridge((path) => path.startsWith('/channels') && !path.includes('/view') && !path.includes('/threads') ? { channels: [{ id: 'c1', type: 'O', name: 'general', display_name: 'Общий', threads_count: 0, unread_count: 3 }] } : { threads: [] });
  render(<ChannelBrowser selectedThreadId={null} onSelectThread={vi.fn()} onReload={reload} />);
  const channel = await screen.findByText('Общий');
  fireEvent.click(channel);
  await waitFor(() => expect(request.mock.calls.filter(([p]) => p === '/channels/c1/view')).toHaveLength(1));
  fireEvent.keyDown(screen.getByTestId('channel-browser'), { key: 'Escape' });
  await waitFor(() => expect(request.mock.calls.filter(([p]) => p === '/channels/c1/view')).toHaveLength(2));
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
});

it('API кодирует channel ID и использует PUT/DELETE custom status', async () => {
  const { request } = bridge(() => ({ status: 'online' }));
  await markChannelViewed('a/b'); await fetchPresenceMe();
  await setCustomStatus({ emoji: 'wave', text: 'На связи' }); await setCustomStatus({ clear: true });
  expect(request.mock.calls.map(([path, init]) => `${init?.method ?? 'GET'} ${path}`)).toEqual(['POST /channels/a%2Fb/view', 'GET /presence/me', 'PUT /presence/me/custom', 'DELETE /presence/me/custom']);
});

it('восстанавливает активный ход, показывает ошибку и синхронизирует defaultOpen', async () => {
  const { emit } = bridge(() => ({ session, messages: [], active_turn: turn }));
  const view = render(<ThreadChatPanel scopeKind="thread" scopeId="t1" />);
  await screen.findByTestId('chat-thinking');
  fireEvent.click(screen.getByTestId('thread-chat-toggle'));
  expect(screen.getByTestId('thread-chat-toggle').getAttribute('aria-expanded')).toBe('false');
  view.rerender(<ThreadChatPanel scopeKind="thread" scopeId="t1" defaultOpen />);
  expect(screen.getByTestId('thread-chat-toggle').getAttribute('aria-expanded')).toBe('true');
  emit({ type: 'chat.updated', session_id: 's1', turn_id: 'turn1', step: { type: 'error', error: { message: 'Модель недоступна' } } });
  fireEvent.click(screen.getByRole('button', { name: /Показать ходы/ }));
  expect(screen.getByRole('alert').textContent).toBe('Модель недоступна');
});
