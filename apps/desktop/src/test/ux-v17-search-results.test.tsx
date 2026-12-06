import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api } from '../api';
import { mapSearchMatchToHit } from '../api/search';
import SearchResultCard, { parseSnippetSegments } from '../components/SearchResultCard';
import SearchWorkspace, { type SearchHitItem } from '../components/SearchWorkspace';
import SearchDialog from '../components/SearchDialog';

vi.mock('../hooks/useLlmAvailability', () => ({
  useLlmAvailability: () => ({ llmAvailable: true, llmStatusReason: null }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const TS = 1700000000000;
const USER_ID = 'abcdefghijklmnopqrstuvwxyz';

const richHit: SearchHitItem = {
  thread_id: 'th1',
  thread_title: 'Деплой пайплайна',
  message_id: 'm1',
  snippet: 'не используется',
  ts: TS,
  author: 'Деплой-бот',
  author_username: 'deploy_bot',
  is_bot: true,
  channel_name: 'devops',
  channel_type: 'O',
  matches_count: 2,
  reply_count: 14,
  context: 'Релиз завтра в пятницу',
  context_ranges: [[0, 5]],
};

describe('mapSearchMatchToHit', () => {
  const group = {
    thread_id: 'th1',
    title: 'Тред',
    channel_id: 'ch1',
    channel_name: 'devops',
    channel_display_name: 'DevOps',
    channel_type: 'O',
    is_dm: false,
    peer_name: null,
    reply_count: 14,
    matches_count: 5,
    matches: [{}, {}],
  };

  it('не подставляет сырой user_id в author', () => {
    const noAuthor = mapSearchMatchToHit(group, { post_id: 'p1', user_id: USER_ID, message: 'x' }, 0);
    expect(noAuthor.author).toBe('');
    const sameAsId = mapSearchMatchToHit(group, { post_id: 'p1', user_id: USER_ID, author: USER_ID }, 0);
    expect(sameAsId.author).toBe('');
    const technical = mapSearchMatchToHit(group, { post_id: 'p1', author: 'a'.repeat(26) }, 0);
    expect(technical.author).toBe('');
    const named = mapSearchMatchToHit(group, { post_id: 'p1', user_id: USER_ID, author: 'Анна' }, 0);
    expect(named.author).toBe('Анна');
  });

  it('пробрасывает поля группы и совпадения', () => {
    const hit = mapSearchMatchToHit(group, {
      post_id: 'p1',
      message: 'текст',
      create_at: TS,
      author: 'Бот',
      author_username: 'bot1',
      is_bot: true,
      override_icon_url: 'https://example.test/i.png',
      hydrate_state: 'done',
      context: 'контекст',
      context_ranges: [[0, 3]],
    }, 0);
    expect(hit).toMatchObject({
      message_id: 'p1', ts: TS, channel_id: 'ch1', channel_name: 'devops', channel_display_name: 'DevOps',
      channel_type: 'O', is_dm: false, reply_count: 14, matches_count: 5, author_username: 'bot1', is_bot: true,
      override_icon_url: 'https://example.test/i.png', hydrate_state: 'done', context: 'контекст',
    });
    expect(hit.context_ranges).toEqual([[0, 3]]);
  });

  it('старый минимальный ответ не падает', () => {
    const hit = mapSearchMatchToHit({ thread_id: 't', matches: [{}] }, { id: 'p2', snippet: 'a' }, 3);
    expect(hit.message_id).toBe('p2');
    expect(hit.reply_count).toBeNull();
    expect(hit.matches_count).toBe(1);
    expect(hit.context).toBeUndefined();
  });
});

describe('parseSnippetSegments', () => {
  const base = { thread_id: 't', thread_title: 'T', message_id: 'm', ts: 0 };

  it('сливает пересекающиеся диапазоны и ограничивает длиной', () => {
    const segs = parseSnippetSegments({ ...base, snippet: '', context: 'abcdefgh', context_ranges: [[4, 20], [0, 3], [2, 5]] });
    expect(segs).toEqual([{ text: 'abcdef', mark: true }.text === 'abcdef' ? { text: 'abcdefgh', mark: true } : { text: '', mark: false }]);
  });

  it('разбирает [совпадение] в snippet', () => {
    const segs = parseSnippetSegments({ ...base, snippet: 'до [цель] после' });
    expect(segs.map((s) => s.mark)).toEqual([false, true, false]);
    expect(segs[1].text).toBe('цель');
  });

  it('snippet без скобок — один обычный сегмент', () => {
    expect(parseSnippetSegments({ ...base, snippet: 'релиз завтра' })).toEqual([{ text: 'релиз завтра', mark: false }]);
  });
});

describe('SearchResultCard', () => {
  it('Corner Anchoring: заголовок, бейджи, автор, время, подсветка', () => {
    const { container } = render(
      <SearchResultCard threadId="th1" title="Деплой пайплайна" hits={[richHit]} onSelectHit={() => {}} />,
    );
    expect(screen.getByTestId('search-place-badge').textContent).toBe('# devops');
    expect(screen.getByTestId('search-matches-count').textContent).toBe('2 совп.');
    expect(screen.getByTestId('search-reply-count').textContent).toBe('14 отв.');
    expect(screen.getByText('BOT')).toBeTruthy();
    expect(screen.getByText('Деплой-бот')).toBeTruthy();
    expect(screen.getByText('@deploy_bot')).toBeTruthy();
    expect(container.querySelector('time')?.getAttribute('datetime')).toBe(new Date(TS).toISOString());
    const marks = container.querySelectorAll('mark.search-mark');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe('Релиз');
    expect(container.querySelectorAll('button button, button a, button input')).toHaveLength(0);
  });

  it('бейдж ЛС и подсветка по [..]', () => {
    const dm: SearchHitItem = {
      thread_id: 'th2', thread_title: 'ЛС', message_id: 'm2', snippet: 'нужен [релиз] сегодня', ts: 0,
      is_dm: true, peer_name: 'Анна',
    };
    const { container } = render(<SearchResultCard threadId="th2" title="ЛС" hits={[dm]} onSelectHit={() => {}} />);
    expect(screen.getByTestId('search-place-badge').textContent).toBe('ЛС · Анна');
    expect(container.querySelector('mark.search-mark')?.textContent).toBe('релиз');
    expect(container.querySelector('time')).toBeNull();
    expect(screen.queryByTestId('search-reply-count')).toBeNull();
  });

  it('plain-text хит без автора остаётся единым текстовым узлом', () => {
    const plain: SearchHitItem = { thread_id: 't3', thread_title: 'Тред', message_id: 'm3', snippet: 'релиз завтра', ts: 0 };
    const onSelect = vi.fn();
    const { container } = render(<SearchResultCard threadId="t3" title="Тред" hits={[plain]} visitedIds={{ m3: true }} onSelectHit={onSelect} />);
    fireEvent.click(screen.getByText('релиз завтра'));
    expect(onSelect).toHaveBeenCalledWith(plain);
    expect(screen.getByTestId('visited-badge')).toBeTruthy();
    expect(container.querySelector('.search-hit__author')).toBeNull();
    expect(container.querySelector('mark')).toBeNull();
  });
});

describe('Cross-Surface Parity', () => {
  it('SearchWorkspace и SearchDialog рендерят одинаковую карточку', async () => {
    render(
      <SearchWorkspace
        query="релиз" llmAssist={false} hits={[richHit]} llmAnswer={null} visitedIds={{}} loading={false} error={null}
        focusSignal={0} onQueryChange={() => {}} onLlmAssistChange={() => {}} onSelectHit={() => {}}
      />,
    );
    const workspaceText = screen.getByTestId('search-group').textContent;
    cleanup();

    vi.spyOn(api, 'search').mockResolvedValue({ hits: [richHit], llm_answer: null });
    const onOpenThread = vi.fn();
    render(<SearchDialog open onClose={() => {}} onOpenThread={onOpenThread} />);
    fireEvent.change(screen.getByLabelText('Поисковый запрос'), { target: { value: 'релиз' } });
    const group = await screen.findByTestId('search-group');
    expect(group.textContent).toBe(workspaceText);
    expect(screen.getByTestId('search-matches-count').textContent).toBe('2 совп.');
    fireEvent.click(screen.getByTestId('search-hit-m1'));
    expect(onOpenThread).toHaveBeenCalledWith('th1');
  });
});
