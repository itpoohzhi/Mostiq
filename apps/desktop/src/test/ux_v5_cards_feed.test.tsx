import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ThreadSummary } from '../api';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { TopicRowItem } from '../components/nav/TopicRow';
import { ReplyQuote, type ReplyQuoteData } from '../components/feed/ReplyQuote';
import MessageFeed from '../components/MessageFeed';
import { extractReplyQuote } from '../lib/replyQuote';

vi.mock('../components/nav/useRowNotify', () => ({
  useRowNotify: () => ({ notifyEnabled: true, soundEnabled: false, toggleNotify: () => {}, toggleSound: () => {} }),
}));
vi.mock('../components/menu/DotMenu', () => ({
  DotMenu: ({ testId }: { testId?: string }) => <button type="button" data-testid={testId}>⋯</button>,
}));

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};

afterEach(cleanup);

const thread = {
  id: 'th-1', title: 'Деплой devops', preview: 'Проверьте пайплайн', unread: 3,
  last_post_at: 1733184120000, channel_type: 'O', channel_name: 'devops_support',
  channel_display_name: 'DevOps Support', resolved_display_name: 'DevOps Support',
} as unknown as ThreadSummary;

const topic = {
  id: 'tp-1', title: 'Топик релиза', first_preview: 'Первое сообщение топика',
  unread_count: 2, last_post_at: 1733184120000,
} as unknown as ThreadSummary;

describe('UX v5 REQ-01 — corner anchoring карточек левой панели', () => {
  it('ThreadRowItem: дата/время и счётчик в правом нижнем углу, без вложенных кнопок', () => {
    const { container } = render(
      <ThreadRowItem thread={thread} selected={false} onSelect={() => {}} rightActionSlot={<button type="button">★</button>} />,
    );
    const stamp = container.querySelector('.rail-row__meta-footer .row-stamp');
    expect(stamp).not.toBeNull();
    expect(stamp?.querySelector('time')?.getAttribute('datetime')).toBeTruthy();
    expect(stamp?.querySelector('.badge')?.textContent).toBe('3');
    expect(container.querySelector('.rail-row__meta-footer .row-meta__left')).not.toBeNull();
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });

  it('TopicRowItem: time.topic-time и badge внутри row-stamp, без «непрочитано:» слева', () => {
    const { container } = render(<TopicRowItem topic={topic} selected={false} onSelect={() => {}} />);
    expect(container.querySelector('.row-stamp time.topic-time')).not.toBeNull();
    expect(container.querySelector('.row-stamp .badge')?.textContent).toBe('2');
    expect(container.textContent).not.toContain('непрочитано:');
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });
});

describe('UX v5 REQ-02 — никаких «Загрузить предыдущие»', () => {
  it('ReplyQuote с missing рендерит компактный блок без кнопок', () => {
    const quote = { author: '', excerpt: '', targetId: 'p-1', missing: true } as unknown as ReplyQuoteData;
    const { container } = render(<ReplyQuote quote={quote} hasMoreBefore onLoadMore={() => {}} />);
    expect(container.querySelector('[data-testid="reply-quote"]')?.getAttribute('data-missing')).toBe('true');
    expect(container.textContent).not.toContain('Загрузить предыдущие');
    expect(container.textContent).not.toContain('Родитель выше в треде');
    expect(container.textContent).toContain('Исходное сообщение недоступно');
    expect(container.querySelectorAll('button')).toHaveLength(0);
  });

  it('MessageFeed использует пассивный верхний сентинел вместо кнопки', () => {
    const { container } = render(<MessageFeed messages={[]} hasMoreBefore onLoadMore={vi.fn()} totalPosts={120} />);
    expect(container.querySelector('[data-testid="feed-top-sentinel"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Загрузить предыдущие');
    expect(container.querySelector('.feed-load-more')).toBeNull();
  });

  it('extractReplyQuote считает цитату найденной, если Core подтянул родителя вне окна', () => {
    const q = extractReplyQuote({
      id: 'p-last', ts: 2, author: 'Вы', text: 'ответ', root_id: 'p-root',
      reply_to_post_id: 'p-root', reply_to_author: 'Алексей Сысоев', reply_to_excerpt: 'Корень инцидента', reply_to_missing: false,
    }, new Map());
    expect(q).toEqual({ targetId: 'p-root', author: 'Алексей Сысоев', excerpt: 'Корень инцидента', missing: false });
  });
});

describe('UX v5 REQ-03 — bubble-density.css и rowMeta.css', () => {
  it('без сырых hex/rgb и со сбросом min-height у author-link-btn', () => {
    const css = readFileSync(path.resolve(__dirname, '../styles/bubble-density.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(css).not.toMatch(/rgba?\(/i);
    expect(css).toMatch(/\.message-header \.author-link-btn\s*\{[^}]*min-height:\s*0/);
    expect(css).toContain('.feed-top-sentinel');
    const rowCss = readFileSync(path.resolve(__dirname, '../components/nav/rowMeta.css'), 'utf8');
    expect(rowCss).toContain('.row-stamp');
    expect(rowCss).toContain('.rail-row__meta-footer');
    expect(rowCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(rowCss).not.toMatch(/rgba?\(/i);
  });
});
