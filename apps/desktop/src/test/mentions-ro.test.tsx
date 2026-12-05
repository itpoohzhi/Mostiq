// W3-C (REQ-05, AD-005): кликабельные @упоминания, омонимы, email/code, локальный fallback resolve.
// Строгий RO: 0 не-GET и 0 сетевых вызовов к MM; чип — внутри <p class="message-text">, вне button.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DirectoryUser, MentionInteraction, ThreadMessage } from '../api/types';
import { MentionChip } from '../components/feed/MentionChip';
import { MessageBody } from '../components/feed/MessageBody';
import { MessageBubble } from '../components/feed/MessageBubble';
import { fetchInbox } from '../api/threads';
import { resolveMentionUsers } from '../api/users';
import ChannelBrowser from '../components/ChannelBrowser';
import { popoverManager } from '../components/menu/popoverManager';

const PRONIN: DirectoryUser[] = [
  { id: 'u2', username: 'andrey.pronin', display_name: 'Андрей Пронин', dm_channel_id: 'dm-2' },
  { id: 'u1', username: 'a.pronin', display_name: 'Андрей Пронин', dm_channel_id: null },
];
const fetchSpy = vi.fn();
const json = (body: unknown): Response =>
  ({ ok: true, status: 200, text: async () => JSON.stringify(body) }) as Response;
const inboxThread = { id: 't1', title: 'T', triage_status: 'done', muted: true, hidden: true, last_post_at: 20, pinned: true };
const message = (text: string): ThreadMessage => ({ id: 'm1', author: 'Иван', text, ts: 1736935200000, user_id: 'u-ivan', is_me: false });

function setupFetch(): void {
  fetchSpy.mockImplementation(async (input: unknown) => {
    const url = String(input);
    if (url.startsWith('/api/v1/users/resolve')) return json({ users: PRONIN });
    if (url.startsWith('/api/v1/channels/dm-2/threads')) return json({ threads: [inboxThread] });
    if (url === '/api/v1/channels') return json({ channels: [{ id: 'dm-2', display_name: 'Андрей Пронин', type: 'D' }], categories: [] });
    if (url.startsWith('/api/v1/inbox')) return json({ threads: [inboxThread], total: 1, has_more: false });
    if (url.startsWith('/api/users/')) return ({ ok: false, status: 404, text: async () => '' }) as Response;
    throw new Error(`unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchSpy);
}

function expectNoMmNetwork(): void {
  for (const call of fetchSpy.mock.calls) {
    expect(String(call[0])).toMatch(/^\/api\/(?:v1\/|users\/)/);
    expect(String(call[0])).not.toContain('/api/v4/');
    const init = call[1] as { method?: string } | undefined;
    expect(init?.method ?? 'GET').toBe('GET');
  }
}

function ResolveHarness({ context }: { context: MentionInteraction }) {
  const [matches, setMatches] = useState<DirectoryUser[]>([]);
  const resolve = async (q: string) => { const found = await resolveMentionUsers(q); setMatches(found); return found; };
  return <p className="message-text"><MentionChip text="@Андрей Пронин" query="Андрей Пронин" matches={matches} context={{ ...context, resolveUsers: resolve }} /></p>;
}

beforeEach(setupFetch);
afterEach(() => {
  vi.unstubAllGlobals();
  fetchSpy.mockReset();
  popoverManager.reset();
  document.getElementById('mostiq-menu-layer')?.remove();
});

describe('@Андрей Пронин: омонимы и строго локальные действия', () => {
  it('клик -> выбор омонима (username ASC) -> Найти/ЛС/Копировать; ЛС без dm_channel_id disabled', async () => {
    const onSearchMention = vi.fn();
    const onOpenDm = vi.fn();
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const context: MentionInteraction = { users: PRONIN, onSearchMention, onOpenDm };
    const view = render(<MessageBody text="@Андрей Пронин, проверь релиз" mentionContext={context} />);
    const chip = screen.getByTestId('mention-chip');
    expect(chip.closest('p.message-text')).not.toBeNull();
    expect(chip.parentElement?.closest('button')).toBeNull();
    fireEvent.click(chip);
    const menu = screen.getByTestId('mention-menu');
    fireEvent.click(within(menu).getByTestId('mention-candidate-a.pronin'));
    const dm = within(menu).getByTestId('mention-action-dm');
    expect(dm.getAttribute('aria-disabled')).toBe('true');
    expect(dm.textContent).toContain('Локальный ЛС-канал не синхронизирован');
    fireEvent.click(dm);
    expect(onOpenDm).not.toHaveBeenCalled();
    fireEvent.click(within(menu).getByTestId('mention-action-search'));
    expect(onSearchMention).toHaveBeenCalledWith(PRONIN[1]);
    fireEvent.click(chip);
    fireEvent.click(within(screen.getByTestId('mention-menu')).getByTestId('mention-candidate-andrey.pronin'));
    fireEvent.click(screen.getByTestId('mention-action-dm'));
    expect(onOpenDm).toHaveBeenCalledWith(PRONIN[0]);
    fireEvent.click(chip);
    fireEvent.click(within(screen.getByTestId('mention-menu')).getByTestId('mention-candidate-andrey.pronin'));
    fireEvent.click(screen.getByTestId('mention-action-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('@andrey.pronin'));
    expect(view.container.querySelectorAll('button button')).toHaveLength(0);
    expectNoMmNetwork();
  });

  it('промах кэша -> локальный GET /users/resolve; пустой справочник деградирует в текст; email цел', async () => {
    const context: MentionInteraction = { users: [], onSearchMention: vi.fn(), resolveUsers: resolveMentionUsers };
    const plain = render(<MessageBody text="@Андрей Пронин, ops@company.ru и @Неизвестный" mentionContext={context} />);
    expect(plain.container.textContent).toContain('ops@company.ru');
    expect(plain.container.querySelectorAll('button')).toHaveLength(0);
    plain.unmount();
    render(<ResolveHarness context={context} />);
    fireEvent.click(screen.getByTestId('mention-chip'));
    await waitFor(() => expect(screen.getByTestId('mention-candidate-a.pronin')).toBeTruthy());
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toMatch(/^\/api\/v1\/users\/resolve\?q=/);
    expect(screen.getByTestId('mention-menu')).toBeTruthy();
    expect(document.querySelectorAll('button button')).toHaveLength(0);
    expectNoMmNetwork();
  });

  it('code-сегменты и inline-код не токенизируются; @Имя Фамилия работает без запятой', () => {
    const context: MentionInteraction = { users: PRONIN, onSearchMention: vi.fn() };
    const text = 'Нужен @Андрей Пронин для доступа, код `@a.pronin` не кликать\n```json\n{ "mention": "@andrey.pronin" }\n```';
    const view = render(<MessageBubble message={message(text)} mentionContext={context} />);
    const chips = view.container.querySelectorAll('button.mention-chip');
    expect(chips).toHaveLength(1);
    const chip = chips[0];
    expect(chip.textContent).toBe('@Андрей Пронин');
    expect(chip.closest('p.message-text')).not.toBeNull();
    expect(chip.closest('article')).not.toBeNull();
    expect(chip.parentElement?.closest('button') ?? null).toBeNull();
    expect(view.container.querySelector('pre.msg-code code')?.textContent).toContain('@andrey.pronin');
    expect(view.container.querySelectorAll('.msg-code button')).toHaveLength(0);
    expect(document.querySelectorAll('button button')).toHaveLength(0);
    expectNoMmNetwork();
  });

  it('openDmRequest открывает ЛС-канал и автоматически выбирает самый свежий топик', async () => {
    const onSelectThread = vi.fn();
    render(<ChannelBrowser selectedThreadId="old-t" onSelectThread={onSelectThread} openDmRequest={{ channelId: 'dm-2', nonce: 1 }} />);
    await waitFor(() => expect(onSelectThread).toHaveBeenCalledWith('t1'));
    expect(screen.getByTestId('active-channel-title').textContent).toContain('Андрей Пронин');
    expectNoMmNetwork();
  });

  it('tab=threads: GET pass-through без фильтрации muted/done и пересортировки', async () => {
    const page = await fetchInbox('threads');
    expect(page.threads.map((t) => t.id)).toEqual(['t1']);
    expect(page.threads[0].muted).toBe(true);
    expect(page.total).toBe(1);
    expect(page.has_more).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toBe('/api/v1/inbox?tab=threads');
    expectNoMmNetwork();
  });
});
