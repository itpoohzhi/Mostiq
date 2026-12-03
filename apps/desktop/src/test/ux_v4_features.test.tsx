import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ExtendedPassport, MentionInteraction, ThreadMessage, ThreadSummary } from '../api/types';
import { ComposerShell } from '../components/ComposerShell';
import MessageFeed from '../components/MessageFeed';
import ThreadHeader from '../components/ThreadHeader';
import { MessageBubble } from '../components/feed/MessageBubble';
import { MessageBody } from '../components/feed/MessageBody';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { TopicRowItem } from '../components/nav/TopicRow';
import { FontSizeKnob } from '../components/settings/FontSizeKnob';
import { tokenizeRichMessage } from '../lib/messageRichTokens';

const SRC_DIR = resolve(import.meta.dirname, '..');

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('UX v4 (#1, #9): нет дублей иконок, rowLayout.css в main.tsx и единая рамка фокуса', () => {
  it('TopicRow не дублирует bell/speaker внутри .rail-row__open; rowLayout.css идёт после styles.css', () => {
    const mainSrc = readFileSync(resolve(SRC_DIR, 'main.tsx'), 'utf8');
    expect(mainSrc.indexOf('./styles.css')).toBeGreaterThan(-1);
    expect(mainSrc.indexOf('./components/nav/rowLayout.css')).toBeGreaterThan(mainSrc.indexOf('./styles.css'));

    const rowCss = readFileSync(resolve(SRC_DIR, 'components/nav/rowLayout.css'), 'utf8');
    expect(rowCss).toMatch(/\.rail-row\.rail-row-grid\s*\{[^}]*display:\s*grid/);
    expect(rowCss).toContain(':has(> .rail-row__open:focus-visible)');

    const topic: ThreadSummary = { id: 'tp-1', title: 'Инцидент БД', first_preview: 'Детали', notify_enabled: 1, sound_enabled: 0, last_post_at: 1700000000000 };
    const { container } = render(<TopicRowItem topic={topic} selected onSelect={vi.fn()} sidebarMode="normal" />);
    expect(container.querySelector('.topic-status-icons')).toBeNull();
    expect(container.querySelectorAll('.rail-row__actions [data-testid^="row-notify-btn-"]')).toHaveLength(1);
    expect(container.querySelectorAll('.rail-row__actions [data-testid^="row-sound-btn-"]')).toHaveLength(1);
    expect(container.querySelectorAll('button button')).toHaveLength(0);
  });
});

describe('UX v4 (#2, #3): место размещения и кликабельные перекрёстные ссылки', () => {
  it('ThreadRow и кликабельный ThreadHeader явно показывают «ЛС · Имя» и «# канал»', () => {
    const onOpenChannel = vi.fn();
    const dmThread: ThreadSummary = {
      id: 'ub7', title: 'Лёха, нашёл причину', channel_id: 'dm-1',
      channel_name: 'Алексей Сысоев', resolved_display_name: 'Алексей Сысоев',
      channel_type: 'D', is_dm: true, last_post_at: 1700000000000,
    };
    const row = render(<ThreadRowItem thread={dmThread} selected={false} onSelect={vi.fn()} />);
    expect(row.getByTestId('thread-row-place-ub7').textContent).toBe('ЛС · Алексей Сысоев');
    row.unmount();

    const chPassport: ExtendedPassport = {
      thread_id: 'th-2', title: 'PgBouncer', title_locked: 0, title_source: 'auto',
      status: 'needs_reply', channel_id: 'ch-infra', channel_name: 'cloud-infra', is_dm: false,
      gist: '', pains: [],
    };
    render(<ThreadHeader passport={chPassport} onOpenPassport={vi.fn()} onOpenChannel={onOpenChannel} />);
    const placeBtn = screen.getByTestId('thread-header-place');
    expect(placeBtn.tagName).toBe('BUTTON');
    expect(placeBtn.textContent).toBe('# cloud-infra');
    fireEvent.click(placeBtn);
    expect(onOpenChannel).toHaveBeenCalledWith('ch-infra');
  });

  it('MessageBody и MessageBubble делают кликабельными ссылки, #каналы, /pl/<id> и автора', async () => {
    const onOpenChannel = vi.fn();
    const onOpenPostLink = vi.fn();
    const onSearchMention = vi.fn();
    const ctx: MentionInteraction = {
      users: [{ id: 'u-alex', username: 'assisoev', display_name: 'Алексей Сысоев', dm_channel_id: 'dm-1' }],
      channels: [{ id: 'ch-infra', type: 'O', name: 'cloud-infra', display_name: 'Cloud Infra', threads_count: 1, unread_count: 0 }],
      onSearchMention,
      onOpenChannel,
      onOpenPostLink,
    };
    const text = 'См. [док](https://docs.example.test/x), #cloud-infra. И https://mm.example.test/gi/pl/ouiih3w1gpb7fba8gt6axaggoo';
    const rich = tokenizeRichMessage(text, null);
    expect(rich.find((t) => t.kind === 'channel')).toEqual({ kind: 'channel', text: '#cloud-infra', slug: 'cloud-infra' });

    render(
      <MessageBubble
        message={{ id: 'm1', user_id: 'u-alex', author: 'Алексей Сысоев', text, ts: 1700000000000 }}
        self={false}
        mentionContext={ctx}
      />,
    );
    fireEvent.click(screen.getByTestId('channel-mention-chip'));
    expect(onOpenChannel).toHaveBeenCalledWith('cloud-infra');

    fireEvent.click(screen.getByTestId('msg-thread-link'));
    expect(onOpenPostLink).toHaveBeenCalledWith('ouiih3w1gpb7fba8gt6axaggoo', 'https://mm.example.test/gi/pl/ouiih3w1gpb7fba8gt6axaggoo');

    fireEvent.click(screen.getByTestId('msg-author-btn'));
    fireEvent.click(await screen.findByText('Найти сообщения автора'));
    expect(onSearchMention).toHaveBeenCalledWith(expect.objectContaining({ id: 'u-alex' }));
  });

  it('MessageBody превращает внешние https-ссылки в безопасные <a> с openExternalDetailed', () => {
    const openExternalSafe = vi.fn().mockResolvedValue({ ok: true });
    (window as unknown as { mostiq?: unknown }).mostiq = { openExternalSafe };
    render(<MessageBody text="Кабинет https://gigagateway.eye.salute.ru/cabinet/" />);
    const link = screen.getByTestId('msg-external-link');
    expect(link.getAttribute('href')).toBe('https://gigagateway.eye.salute.ru/cabinet/');
    fireEvent.click(link);
    expect(openExternalSafe).toHaveBeenCalledWith('https://gigagateway.eye.salute.ru/cabinet/');
  });
});

describe('UX v4 (#4–#8): шрифт, отступы, пунктир, sticky-дата и Composer без кнопки MM', () => {
  it('FontSizeKnob настраивает --message-font-size; CSS задаёт пунктир 100%, sticky-дату и компактные отступы', () => {
    const onSet = vi.fn();
    render(<FontSizeKnob density="cozy" overrides={{}} onSetOverride={onSet} />);
    const slider = screen.getByTestId('font-size-slider') as HTMLInputElement;
    expect(slider.value).toBe('15');
    fireEvent.change(slider, { target: { value: '18' } });
    expect(onSet).toHaveBeenCalledWith('--message-font-size', '18px');

    const bubblesCss = readFileSync(resolve(SRC_DIR, 'styles/bubbles.css'), 'utf8');
    expect(bubblesCss).toMatch(/\.feed-day-separator\s*\{[^}]*width:\s*100%/);
    expect(bubblesCss).toMatch(/\.feed-day-separator::before[\s\S]*border-top:\s*1px dashed/);
    expect(bubblesCss).toMatch(/\.feed-sticky-day\s*\{[^}]*position:\s*sticky/);

    const tokensCss = readFileSync(resolve(SRC_DIR, 'tokens.css'), 'utf8');
    expect(tokensCss).toContain('--message-font-size: 15px');
  });

  it('MessageFeed рисует разделитель первого дня и sticky-header при прокрутке с актуальной датой', () => {
    const d1 = new Date(2026, 10, 1, 12, 0).getTime();
    const d2 = new Date(2026, 10, 2, 12, 0).getTime();
    const msgs: ThreadMessage[] = [
      { id: 'm1', author: 'Аня', text: 'День 1', ts: d1 },
      { id: 'm2', author: 'Борис', text: 'День 2', ts: d2 },
    ];
    render(<MessageFeed messages={msgs} threadId="th-sticky" />);
    expect(screen.getByTestId('day-sep-m1').textContent).toContain('1 ноября');
    expect(screen.getByTestId('day-sep-m2').textContent).toContain('2 ноября');

    const scroller = screen.getByTestId('message-feed-scroll') as HTMLDivElement;
    Object.defineProperty(scroller, 'scrollTop', { value: 120, configurable: true });
    fireEvent.scroll(scroller);
    expect(screen.getByTestId('sticky-day-header').textContent).toBeTruthy();
  });

  it('ComposerShell не содержит mm-send-btn и выравнивает Enter-подсказку по правому краю', () => {
    const composerCss = readFileSync(resolve(SRC_DIR, 'components/composer/composer.css'), 'utf8');
    expect(composerCss).toMatch(/\.composer-hint\s*\{[^}]*margin-left:\s*auto/);
    render(<ComposerShell threadId="th-1" value="" placeholder="Ответ…" onChange={vi.fn()} />);
    expect(screen.queryByTestId('mm-send-btn')).toBeNull();
    expect(screen.getByTestId('composer-enter-hint').textContent).toContain('Enter — отправить');
  });
});
