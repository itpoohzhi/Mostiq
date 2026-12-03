// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageBody } from '../components/feed/MessageBody';
import { ReactionPill } from '../components/feed/ReactionPill';
import { ReplyQuote } from '../components/feed/ReplyQuote';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { TopicRowItem } from '../components/nav/TopicRow';
import ThreadHeader from '../components/ThreadHeader';

describe('Wave 4 Markdown & Emoji UI (0 nested buttons, safe React nodes)', () => {
  it('renders ThreadRow & TopicRow markdown/emoji cleanly with zero nested buttons or anchors', () => {
    const thread = {
      id: 't-md-1',
      channel_id: 'ch-1',
      title: ':jira_task: Запрос [TPDZO-83344](https://tasks.example.ru/browse/TPDZO-83344)',
      preview: '**Стойко** изменил `OOMKilled` ~cloud-infra @alice',
      unread: 0,
      reply_count: 14,
      last_post_at: 1733200000000,
    };
    const { container } = render(
      <>
        <ThreadRowItem thread={thread} selected={false} sidebarMode="normal" onSelect={vi.fn()} />
        <TopicRowItem topic={{ ...thread, id: 'top-1', first_preview: thread.preview }} selected={false} sidebarMode="normal" onSelect={vi.fn()} />
      </>,
    );
    const openBtns = container.querySelectorAll('button.rail-row__open');
    expect(openBtns).toHaveLength(2);
    openBtns.forEach((btn) => {
      expect(btn.querySelectorAll('button')).toHaveLength(0);
      expect(btn.querySelectorAll('a')).toHaveLength(0);
    });
    expect(container.querySelector('.emoji-badge--task')?.textContent).toBe('JIRA');
    expect(container.querySelector('.md-inline-code')?.textContent).toBe('OOMKilled');
    // REQ-04: reply_count=14 must NOT leak as unread badge when unread=0
    expect(container.querySelector('[data-testid="unread-count-t-md-1"]')).toBeNull();
  });

  it('renders MessageBody blocks, techsupp single-backtick fences, ReplyQuote, ThreadHeader & ReactionPill', () => {
    const body = '# Заголовок\n\n:status-info: **Рахманкулов** изменил:\n`\nУточнение\n`\n- Пункт `PgBouncer` :male-technologist:\n> Цитата';
    const { container } = render(
      <>
        <MessageBody text={body} />
        <ReplyQuote quote={{ targetId: 'p0', author: 'Артём', excerpt: ':radiobutton: **Статус** [док](https://docs.example.ru)', missing: false }} onJumpToMessage={vi.fn()} />
        <ThreadHeader
          passport={{
            thread_id: 't1',
            title: ':jira_task: Инцидент `OOMKilled`',
            title_locked: 0,
            title_source: 'auto',
            status: 'needs_reply',
            gist: '',
            pains: [],
            channel_id: 'ch1',
          }}
          onOpenPassport={vi.fn()}
        />
        <ReactionPill reaction={{ emoji_name: 'radiobutton', count: 2, me: true }} onToggle={vi.fn()} />
        <ReactionPill reaction={{ emoji_name: 'status-info', count: 1, me: false }} onToggle={vi.fn()} />
      </>,
    );
    expect(container.querySelector('.md-heading')?.textContent).toBe('Заголовок');
    expect(container.querySelector('pre.msg-code code')?.textContent).toBe('Уточнение');
    expect(container.querySelector('.emoji-badge--info')?.textContent).toBe('INFO');
    expect(container.querySelector('.md-quote')).not.toBeNull();
    expect(container.querySelector('.md-list li code')?.textContent).toBe('PgBouncer');
    const quoteBtn = screen.getByTestId('reply-quote');
    expect(quoteBtn.querySelectorAll('button')).toHaveLength(0);
    expect(quoteBtn.querySelectorAll('a')).toHaveLength(0);
    expect(screen.getByTestId('reaction-pill-radiobutton').textContent).toContain('🔘');
  });
});
