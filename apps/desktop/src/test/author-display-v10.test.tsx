// @vitest-environment jsdom
// Wave 0 / REQ-03 (red): ux-contracts §4.1, T-GUI-03.1-03.4. Prod-код не меняется, тесты падают по существу.
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ThreadMessage } from '../api/types';
import * as displayLabel from '../lib/displayLabel';
import MessageFeed from '../components/MessageFeed';
import { ReplyQuote } from '../components/feed/ReplyQuote';

const RAW_ID = 'xyz9876543210xyz9876543210';
const RAW_RE = /^[a-z0-9]{26}$/;

type AuthorState = 'full' | 'username' | 'pending' | 'unresolved';
interface Input {
  display_name?: string; nickname?: string; username?: string; author?: string; user_id?: string;
  hydrate_state?: 'pending' | 'done' | 'failed';
}
type Resolve = (input: Input) => { label: string; state: AuthorState };

function resolveFn(): Resolve {
  const fn = (displayLabel as unknown as { resolveAuthorDisplay?: Resolve }).resolveAuthorDisplay;
  expect(typeof fn, 'displayLabel.resolveAuthorDisplay должен быть экспортирован (§4.1)').toBe('function');
  return fn as Resolve;
}

/** Расширенная фикстура: поля REQ-03 пока не входят в ThreadMessage. */
function post(extra: Record<string, unknown>): ThreadMessage {
  return { id: 'p1', author: RAW_ID, text: 'Привет', ts: 1_700_000_000_000, user_id: RAW_ID, ...extra } as unknown as ThreadMessage;
}

function textNodes(root: Element): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push((n.textContent ?? '').trim());
  return out.filter(Boolean);
}

afterEach(() => cleanup());

describe('resolveAuthorDisplay: таблица приоритетов §4.1', () => {
  it('1: display_name → full', () => {
    expect(resolveFn()({ display_name: 'Виталий Копачев', username: 'vkopachev', author: 'x' }))
      .toEqual({ label: 'Виталий Копачев', state: 'full' });
  });
  it('1: сырой display_name пропускается, берётся следующий приоритет', () => {
    expect(resolveFn()({ display_name: RAW_ID, nickname: 'Vit' })).toEqual({ label: 'Vit', state: 'full' });
  });
  it('2: nickname → full', () => {
    expect(resolveFn()({ nickname: 'Vit', username: 'vkopachev' })).toEqual({ label: 'Vit', state: 'full' });
  });
  it('3: author не сырой ID и не «Участник» → full', () => {
    expect(resolveFn()({ author: 'Иван Петров', username: 'ipetrov' })).toEqual({ label: 'Иван Петров', state: 'full' });
  });
  it('3: author = сырой ID или «Участник» не используется, берётся @username', () => {
    expect(resolveFn()({ author: RAW_ID, username: 'vkopachev', hydrate_state: 'done' })).toEqual({ label: '@vkopachev', state: 'username' });
    expect(resolveFn()({ author: 'Участник', username: 'vkopachev' })).toEqual({ label: '@vkopachev', state: 'username' });
  });
  it('5: сырой author + pending без username → скелетон без текста', () => {
    expect(resolveFn()({ author: RAW_ID, user_id: RAW_ID, hydrate_state: 'pending' })).toEqual({ label: '', state: 'pending' });
  });
  it('6: failed/без данных → «Неизвестный пользователь» (unresolved)', () => {
    expect(resolveFn()({ author: RAW_ID, user_id: RAW_ID, hydrate_state: 'failed' })).toEqual({ label: 'Неизвестный пользователь', state: 'unresolved' });
    expect(resolveFn()({ author: 'Участник' })).toEqual({ label: 'Неизвестный пользователь', state: 'unresolved' });
  });
  it('displayAuthorLabel(rawId) — обёртка с фолбэком пустой строкой, не «Участник»', () => {
    expect(displayLabel.displayAuthorLabel(RAW_ID)).toBe('');
    expect(displayLabel.displayAuthorLabel('Участник')).toBe('');
  });
});

describe('DOM ленты: T-GUI-03.1-03.3', () => {
  it('03.1 pending: нет «Участник» и 26-символьных узлов, есть [data-author-state=pending]', () => {
    const { container } = render(<MessageFeed messages={[post({ hydrate_state: 'pending' })]} threadId="t1" meUserId="u-me" />);
    const nodes = textNodes(container);
    expect(nodes.filter((t) => t.includes('Участник'))).toEqual([]);
    expect(nodes.filter((t) => RAW_RE.test(t))).toEqual([]);
    const skeleton = container.querySelector('[data-author-state="pending"]');
    expect(skeleton, 'скелетон автора [data-author-state=pending]').not.toBeNull();
    expect((skeleton?.textContent ?? '').trim()).toBe('');
    expect(skeleton?.getAttribute('aria-label')).toBe('Загрузка имени');
  });
  it('03.2 username + done: текст автора @vkopachev', () => {
    const { container } = render(<MessageFeed messages={[post({ author_username: 'vkopachev', hydrate_state: 'done' })]} threadId="t1" meUserId="u-me" />);
    expect(container.querySelector('[data-author-state="username"]')).not.toBeNull();
    const author = container.querySelector('.message-author');
    expect(author?.textContent?.trim()).toBe('@vkopachev');
    expect(textNodes(container).filter((t) => RAW_RE.test(t))).toEqual([]);
  });
  it('03.3 ФИО: текст «Виталий Копачев», цвет var(--author-N)', () => {
    const msg = post({ author: 'Виталий Копачев', author_username: 'vkopachev', hydrate_state: 'done' });
    const { container } = render(<MessageFeed messages={[msg]} threadId="t1" meUserId="u-me" />);
    const author = container.querySelector('.message-author') as HTMLElement | null;
    expect(author?.textContent?.trim()).toBe('Виталий Копачев');
    expect(author?.getAttribute('style') ?? '').toMatch(/var\(--author-\d+\)/);
    expect(container.querySelector('[data-author-state="full"]')).not.toBeNull();
  });
});

describe('ReplyQuote: T-GUI-03.4', () => {
  it('03.4 missing без автора: нет .reply-quote__author, есть «Исходное сообщение недоступно»', () => {
    const { container } = render(<ReplyQuote quote={{ targetId: 'p0', author: '', excerpt: '', missing: true }} />);
    expect(container.querySelector('.reply-quote__author')).toBeNull();
    expect(container.textContent).toContain('Исходное сообщение недоступно');
    expect(container.textContent).not.toContain('Участник');
  });
  it('missing с сырым ID автора: строка автора скрыта, ID и «Участник» не выводятся', () => {
    const { container } = render(<ReplyQuote quote={{ targetId: 'p0', author: RAW_ID, excerpt: '', missing: true }} />);
    expect(container.querySelector('.reply-quote__author')).toBeNull();
    expect(container.textContent).not.toContain(RAW_ID);
    expect(container.textContent).not.toContain('Участник');
    expect(container.textContent).toContain('Исходное сообщение недоступно');
  });
  it('не-missing без известного автора: нет литерала «Участник» и сырого ID', () => {
    const { container } = render(<ReplyQuote quote={{ targetId: 'p0', author: RAW_ID, excerpt: 'Текст', missing: false }} />);
    expect(container.textContent).not.toContain('Участник');
    expect(container.textContent).not.toContain(RAW_ID);
  });
});
