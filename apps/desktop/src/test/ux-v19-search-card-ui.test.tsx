// @vitest-environment jsdom
// UX-v19 REQ-07: реальные аватары, строка llm_reason, панель LLM-поиска по базе (без кнопок), снипет до 4 строк.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SearchLlmPanel from '../components/SearchLlmPanel';
import SearchResultCard from '../components/SearchResultCard';
import type { SearchHitItem } from '../components/SearchWorkspace';

vi.mock('../components/avatar/Avatar', async () => {
  const { createElement } = await import('react');
  return {
    Avatar: (p: { userId: string; name?: string; size?: number }) => createElement('span', {
      'data-testid': 'avatar', 'data-user': p.userId, 'data-name': p.name ?? '', 'data-size': String(p.size),
    }),
  };
});
vi.mock('../hooks/useAvatar', async (orig) => ({
  ...(await orig<typeof import('../hooks/useAvatar')>()),
  useProxyIcon: (url?: string) => ({ url: url ? 'blob:bot-icon' : null, loading: false, error: false }),
}));

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TS = Date.now() - 3600_000;
const hit = (id: string, extra: Partial<SearchHitItem> = {}): SearchHitItem => ({
  thread_id: `t-${id}`, thread_title: `Тред ${id}`, message_id: id, snippet: `текст ${id}`, ts: TS, ...extra,
});
const card = (hits: SearchHitItem[]) => render(<SearchResultCard threadId="t" title="T" hits={hits} onSelectHit={() => {}} />);

afterEach(cleanup);

describe('SearchResultCard: аватары', () => {
  it('человек с user_id → реальный <Avatar size=24> внутри search-hit-avatar', () => {
    card([hit('h1', { user_id: 'u_anna', author: 'Анна Иванова', author_username: 'anna', author_initial: 'А' })]);
    const wrap = screen.getByTestId('search-hit-avatar');
    const avatar = wrap.querySelector('[data-testid="avatar"]');
    expect(avatar?.getAttribute('data-user')).toBe('u_anna');
    expect(avatar?.getAttribute('data-name')).toBe('Анна Иванова');
    expect(avatar?.getAttribute('data-size')).toBe('24');
    expect(wrap.className).toContain('has-media');
  });

  it('без user_id (или пустой) → инициал-запасной вариант, Avatar не рендерится', () => {
    for (const user_id of [undefined, null, '  ']) {
      const { unmount } = card([hit('h2', { user_id, author: 'Анна', author_initial: 'А' })]);
      expect(screen.getByTestId('search-hit-avatar').textContent).toBe('А');
      expect(screen.queryByTestId('avatar')).toBeNull();
      unmount();
    }
  });

  it('бот: иконка из proxy-icon, иначе BotIcon; Avatar человека не используется даже при user_id', () => {
    const { unmount } = card([hit('b1', { is_bot: true, user_id: 'u_bot', author: 'Мониторинг', override_icon_url: 'https://cdn.example/i.png' })]);
    const img = screen.getByTestId('search-hit-avatar').querySelector('img');
    expect(img?.getAttribute('src')).toBe('blob:bot-icon');
    expect(screen.queryByTestId('avatar')).toBeNull();
    unmount();
    card([hit('b2', { is_bot: true, user_id: 'u_bot', author: 'Мониторинг' })]);
    expect(screen.getByTestId('search-hit-avatar').querySelector('svg')).toBeTruthy();
  });
});

describe('SearchResultCard: llm_reason и сниппет', () => {
  it('llm_reason рендерится с префиксом ✦ и без курсива; без причины — строки нет', () => {
    const { container } = card([hit('r1', { llm_reason: 'Прямо отвечает на вопрос о сроках', llm_selected: true, llm_rank: 1 }), hit('r2')]);
    const reasons = screen.getAllByTestId('search-hit-llm-reason');
    expect(reasons).toHaveLength(1);
    expect(reasons[0].textContent).toBe('✦ Прямо отвечает на вопрос о сроках');
    expect(container.querySelector('.search-hit__llm-reason em, .search-hit__llm-reason i')).toBeNull();
  });

  it('сниппет — контейнер search-hit-snippet с единственным потоком (подсветка не ломает clamp)', () => {
    const { container } = card([hit('s1', { context: 'Деплой завтра утром', context_ranges: [[0, 6]], snippet: '' })]);
    const snippet = container.querySelector('.search-hit-snippet');
    expect(snippet?.children).toHaveLength(1);
    expect(snippet?.querySelector('mark.search-mark')?.textContent).toBe('Деплой');
  });

  it('заголовок карточки и чип канала остаются отдельными элементами', () => {
    card([hit('c1', { channel_display_name: 'Разработка', channel_type: 'O' })]);
    expect(screen.getByTestId('search-place-badge').textContent).toBe('# Разработка');
    expect(screen.getByTestId('search-group').querySelector('h3.search-group-title')).toBeTruthy();
  });
});

describe('SearchLlmPanel: LLM-поиск по базе', () => {
  const retrieval = { status: 'ok' as const, mode: 'retrieval' as const, selectedCount: 3, candidatesCount: 17, queries: ['deploy', 'выкатка'], answer: 'Итог по **базе**', model: 'giga' };

  it('retrieval: бейдж «отобрано N из M», чипы запросов (read-only), краткий ответ', () => {
    const { container } = render(<SearchLlmPanel info={retrieval} />);
    expect(screen.getByTestId('search-llm-retrieval-badge').textContent).toBe('LLM-поиск по базе · отобрано 3 из 17');
    const chips = Array.from(screen.getByTestId('search-llm-queries').querySelectorAll('li')).map((li) => li.textContent);
    expect(chips).toEqual(['deploy', 'выкатка']);
    expect(container.querySelector('.search-llm__body strong')?.textContent).toBe('базе');
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(screen.queryByTestId('search-llm-expanded')).toBeNull();
  });

  it('retrieval без ответа всё равно показывает шапку; без кандидатов — просто «отобрано N»', () => {
    render(<SearchLlmPanel info={{ ...retrieval, answer: null, candidatesCount: null }} />);
    expect(screen.getByTestId('search-llm-retrieval-badge').textContent).toBe('LLM-поиск по базе · отобрано 3');
  });

  it('assist-режим сохраняет прежний вид; EMPTY_SELECTION — честное предупреждение', () => {
    const { rerender } = render(<SearchLlmPanel info={{ status: 'ok', mode: 'assist', answer: 'Текст', expandedQuery: 'релиз' }} />);
    expect(screen.getByTestId('search-llm-expanded').textContent).toBe('расширен: «релиз»');
    expect(screen.queryByTestId('search-llm-retrieval-badge')).toBeNull();
    rerender(<SearchLlmPanel info={{ status: 'fallback', error: { code: 'LLM_EMPTY_SELECTION', message: 'x' } }} />);
    expect(screen.getByRole('note').textContent).toBe('LLM не нашла подходящих сообщений в базе. Показаны результаты полнотекстового поиска.');
  });

  it('SearchLlmPanel.tsx не содержит <button> (инвариант)', () => {
    expect(readFileSync(resolve(SRC, 'components/SearchLlmPanel.tsx'), 'utf8')).not.toMatch(/<button/);
  });
});
