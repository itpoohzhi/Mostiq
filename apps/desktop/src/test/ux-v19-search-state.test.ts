// @vitest-environment jsdom
// UX-v19 REQ-07: двухфазный поиск — retrieval заменяет FTS, fallback честен, гонка запросов, маппинг api/search.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { mapSearchMatchToHit, searchMessages } from '../api/search';
import type { SearchMessagesResult } from '../api/searchTypes';
import type { SearchHitItem } from '../components/SearchWorkspace';
import { isCurated, useSearchState } from '../hooks/useSearchState';

const settingsMock = vi.hoisted(() => ({ fetchLlmSettings: vi.fn() }));
vi.mock('../api/settings', async (orig) => ({ ...(await orig<typeof import('../api/settings')>()), ...settingsMock }));
const clientMock = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), ...clientMock }));

const TS = Date.now() - 3600_000;
const hit = (id: string, extra: Partial<SearchHitItem> = {}): SearchHitItem => ({
  thread_id: `t-${id}`, thread_title: `Тред ${id}`, message_id: id, snippet: `текст ${id}`, ts: TS, ...extra,
});
const result = (hits: SearchHitItem[], extra: Partial<SearchMessagesResult> = {}): SearchMessagesResult => ({ hits, llm_answer: null, ...extra });
const curatedResult = (hits: SearchHitItem[], extra: Partial<SearchMessagesResult> = {}) => result(hits, {
  llm_status: 'ok', llm_mode: 'retrieval', llm_selected_count: hits.length, llm_candidates_count: 9, llm_queries: ['deploy'], llm_answer: 'Итог', ...extra,
});
const ids = (hook: { current: { searchHits: SearchHitItem[] } }) => hook.current.searchHits.map((h) => h.message_id);

beforeEach(() => {
  const store = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() { return store.size; },
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      getItem: (key: string) => store.get(String(key)) ?? null,
      setItem: (key: string, value: string) => { store.set(String(key), String(value)); },
      removeItem: (key: string) => { store.delete(String(key)); },
      clear: () => store.clear(),
    } satisfies Storage,
  });
  window.localStorage.setItem('mostiq.search.llm', '1');
  settingsMock.fetchLlmSettings.mockResolvedValue({ search_assist_enabled: true });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function mockSearch(llm: (q: string) => Promise<SearchMessagesResult>, fts = [hit('a'), hit('b')]) {
  return vi.spyOn(api, 'search').mockImplementation((q, o) => (o?.llm ? llm(q) : Promise.resolve(result(fts))));
}

describe('isCurated', () => {
  it('нужны и режим retrieval, и хотя бы один отобранный хит', () => {
    expect(isCurated(curatedResult([hit('x')]))).toBe(true);
    expect(isCurated(curatedResult([hit('x')], { llm_selected_count: 0 }))).toBe(false);
    expect(isCurated(curatedResult([hit('x')], { llm_mode: 'assist' }))).toBe(false);
    expect(isCurated(result([hit('x')]))).toBe(false);
  });
});

describe('useSearchState: LLM-выдача заменяет FTS', () => {
  it('FTS виден сразу; retrieval заменяет хиты и счётчик, статус несёт запросы и числа', async () => {
    let finish: (v: SearchMessagesResult) => void = () => {};
    mockSearch(() => new Promise((r) => { finish = r; }));
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    act(() => hook.current.setSearchQuery('деплой'));
    await waitFor(() => expect(ids(hook)).toEqual(['a', 'b']));
    act(() => hook.current.submitSearchNow()); // UX-v20: LLM стартует по Enter (либо после паузы ввода)
    await waitFor(() => expect(hook.current.searchLlmInfo.status).toBe('loading'));
    await act(async () => finish(curatedResult([hit('c', { llm_selected: true, llm_rank: 1, llm_reason: 'Потому что' }), hit('d')])));
    expect(ids(hook)).toEqual(['c', 'd']);
    expect(hook.current.searchTotalHits).toBe(2);
    expect(hook.current.searchCurated).toBe(true);
    expect(hook.current.searchLlmInfo).toMatchObject({ status: 'ok', mode: 'retrieval', queries: ['deploy'], selectedCount: 2, candidatesCount: 9, answer: 'Итог' });
  });

  it.each([
    ['0 отобранных', curatedResult([hit('c')], { llm_selected_count: 0 }), ['a', 'b', 'c']],
    ['нет хитов', curatedResult([]), ['a', 'b']],
  ])('retrieval: %s — выдача не заменяется', async (_name, res, expected) => {
    mockSearch(async () => res);
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    act(() => hook.current.setSearchQuery('деплой'));
    await waitFor(() => expect(ids(hook)).toEqual(['a', 'b']));
    act(() => hook.current.submitSearchNow());
    await waitFor(() => expect(hook.current.searchLlmInfo.status).toBe('ok'));
    expect(hook.current.searchCurated).toBe(false);
    expect(ids(hook)).toEqual(expected);
  });

  it('fallback показывает FTS и честный llm_error.code', async () => {
    mockSearch(async () => result([hit('a'), hit('b')], { llm_status: 'fallback', llm_mode: 'fts', llm_error: { code: 'LLM_EMPTY_SELECTION', message: 'm' } }));
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    act(() => hook.current.setSearchQuery('деплой'));
    act(() => hook.current.submitSearchNow());
    await waitFor(() => expect(hook.current.searchLlmInfo.status).toBe('fallback'));
    expect(hook.current.searchLlmInfo.error?.code).toBe('LLM_EMPTY_SELECTION');
    expect(hook.current.searchCurated).toBe(false);
    expect(ids(hook)).toEqual(['a', 'b']);
  });

  it('снятие галочки LLM возвращает локальный FTS', async () => {
    mockSearch(async () => curatedResult([hit('z')]));
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    act(() => hook.current.setSearchQuery('деплой'));
    await waitFor(() => expect(ids(hook)).toEqual(['a', 'b']));
    act(() => hook.current.submitSearchNow());
    await waitFor(() => expect(ids(hook)).toEqual(['z']));
    act(() => hook.current.setSearchLlm(false));
    await waitFor(() => expect(hook.current.searchLlmInfo.status).toBe('off'));
    expect(hook.current.searchCurated).toBe(false);
    expect(ids(hook)).toEqual(['a', 'b']);
  });

  it('устаревший LLM-ответ (смена запроса) не подменяет выдачу нового запроса', async () => {
    const pending = new Map<string, (v: SearchMessagesResult) => void>();
    mockSearch((q) => new Promise((r) => { pending.set(q, r); }));
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    act(() => hook.current.setSearchQuery('деплой'));
    act(() => hook.current.submitSearchNow());
    await waitFor(() => expect(pending.has('деплой')).toBe(true));
    act(() => hook.current.setSearchQuery('релиз'));
    act(() => hook.current.submitSearchNow());
    await waitFor(() => expect(pending.has('релиз')).toBe(true));
    await act(async () => pending.get('деплой')?.(curatedResult([hit('old')])));
    expect(hook.current.searchCurated).toBe(false);
    expect(ids(hook)).not.toContain('old');
    await act(async () => pending.get('релиз')?.(curatedResult([hit('new')])));
    expect(ids(hook)).toEqual(['new']);
  });
});

describe('api/search: поля UX-v19', () => {
  it('user_id и llm_* хита/ответа не теряются', async () => {
    clientMock.apiFetch.mockResolvedValueOnce({
      groups: [{ thread_id: 't1', title: 'T', channel_id: 'c', matches: [
        { post_id: 'p1', user_id: 'u_anna', create_at: TS, llm_selected: true, llm_rank: 1, llm_reason: ' Отвечает на вопрос ', match_kind: 'llm_selected' },
        { post_id: 'p2', user_id: '', create_at: TS },
      ] }],
      llm_status: 'ok', llm_mode: 'retrieval', llm_queries: ['deploy', '', 7], llm_candidates_count: 12, llm_selected_count: 1,
    });
    const res = await searchMessages('деплой', { llm: true });
    expect(res).toMatchObject({ llm_mode: 'retrieval', llm_queries: ['deploy'], llm_candidates_count: 12, llm_selected_count: 1 });
    expect(res.hits[0]).toMatchObject({ user_id: 'u_anna', llm_selected: true, llm_rank: 1, llm_reason: 'Отвечает на вопрос', match_kind: 'llm_selected' });
    expect(res.hits[1].user_id).toBeUndefined();
    expect(res.hits[1].llm_selected).toBeUndefined();
    clientMock.apiFetch.mockResolvedValueOnce({ groups: [], llm_mode: 'bogus' });
    expect((await searchMessages('x', { llm: true })).llm_mode).toBeUndefined();
    expect(mapSearchMatchToHit({ thread_id: 't' }, { post_id: 'p' }, 0).llm_reason).toBeUndefined();
  });
});
