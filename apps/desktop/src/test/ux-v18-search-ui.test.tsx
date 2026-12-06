// @vitest-environment jsdom
// UX-v18 REQ-03: двухфазный поиск, панель LLM-ассистента, честная карточка автора, Corner Anchoring.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { mapSearchMatchToHit, searchMessages, type SearchMessagesResult } from '../api/search';
import SearchLlmPanel from '../components/SearchLlmPanel';
import SearchResultCard from '../components/SearchResultCard';
import SearchWorkspace, { type SearchHitItem } from '../components/SearchWorkspace';
import { mergeHits, useSearchState, SEARCH_LLM_STORAGE_KEY } from '../hooks/useSearchState';
import { authorInitial, formatSearchTime, llmReasonText } from '../lib/searchCardFormat';

const availabilitySpy = vi.fn(() => ({ llmAvailable: true, llmStatusReason: null }));
vi.mock('../hooks/useLlmAvailability', () => ({ useLlmAvailability: () => availabilitySpy() }));
const settingsMock = vi.hoisted(() => ({ fetchLlmSettings: vi.fn() }));
vi.mock('../api/settings', async (orig) => ({ ...(await orig<typeof import('../api/settings')>()), ...settingsMock }));
const clientMock = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../api/client', async (orig) => ({ ...(await orig<typeof import('../api/client')>()), ...clientMock }));

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const SRC = resolve(ROOT, 'apps/desktop/src');
const TS = Date.now() - 3600_000;

const hit = (id: string, extra: Partial<SearchHitItem> = {}): SearchHitItem => ({
  thread_id: `t-${id}`, thread_title: `Тред ${id}`, message_id: id, snippet: `текст ${id}`, ts: TS, ...extra,
});
const result = (hits: SearchHitItem[], extra: Partial<SearchMessagesResult> = {}): SearchMessagesResult => ({ hits, llm_answer: null, ...extra });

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
  window.localStorage.clear();
  settingsMock.fetchLlmSettings.mockResolvedValue({ search_assist_enabled: false });
  availabilitySpy.mockClear();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('searchCardFormat', () => {
  it('время: текущий год — с часами, иной год — с годом', () => {
    const now = new Date(2026, 5, 15, 12, 0);
    expect(formatSearchTime(new Date(2026, 0, 3, 9, 5).getTime(), now)).toMatch(/09:05/);
    const other = formatSearchTime(new Date(2023, 10, 14, 9, 5).getTime(), now);
    expect(other).toMatch(/2023/);
    expect(other).not.toMatch(/09:05/);
    expect(formatSearchTime(0, now)).toBe('');
  });

  it('инициал и причины отказа', () => {
    expect(authorInitial('анна', 'x')).toBe('А');
    expect(authorInitial('', '@bob')).toBe('B');
    expect(authorInitial(null, undefined)).toBe('?');
    expect(llmReasonText('LLM_NO_TOKEN')).toBe('не задан токен');
    expect(llmReasonText('LLM_DISABLED')).toBe('отключён в настройках');
    expect(llmReasonText('LLM_NO_MODEL')).toBe('не настроен');
    expect(llmReasonText('LLM_TIMEOUT')).toBe('превышено время ожидания');
    expect(llmReasonText('LLM_AUTH')).toBe('токен отклонён (401/403)');
    expect(llmReasonText('LLM_HTTP_502')).toBe('сервис вернул ошибку');
    expect(llmReasonText('LLM_NETWORK')).toBe('нет связи с GigaGateway');
    expect(llmReasonText('LLM_PARSE')).toBe('ответ не распознан');
    expect(llmReasonText('X', 'сообщение ядра')).toBe('сообщение ядра');
  });
});

describe('SearchLlmPanel', () => {
  it('loading: role=status со счётчиком секунд', () => {
    render(<SearchLlmPanel info={{ status: 'loading' }} />);
    const el = screen.getByRole('status');
    expect(el.className).toContain('search-llm--loading');
    expect(el.textContent).toMatch(/LLM-ассистент анализирует… 0 с/);
  });

  it('ok: Markdown-ответ, модель и бейдж расширенного запроса', () => {
    render(<SearchLlmPanel info={{ status: 'ok', answer: 'Деплой **завтра** [2]', model: 'deepseek', expandedQuery: 'релиз' }} />);
    const panel = screen.getByTestId('search-llm-answer');
    expect(panel.className).toContain('search-llm--ok');
    expect(panel.querySelector('.search-llm__body strong')?.textContent).toBe('завтра');
    expect(screen.getByTestId('search-llm-model').textContent).toBe('deepseek');
    expect(screen.getByTestId('search-llm-expanded').textContent).toBe('расширен: «релиз»');
  });

  it('fallback/disabled: честная причина; skipped/off — ничего', () => {
    const { rerender, container } = render(<SearchLlmPanel info={{ status: 'disabled', error: { code: 'LLM_NO_TOKEN', message: 'x' } }} />);
    expect(screen.getByRole('note').textContent).toBe('LLM-ассистент недоступен: не задан токен. Показаны результаты полнотекстового поиска.');
    rerender(<SearchLlmPanel info={{ status: 'fallback', error: { code: 'LLM_AUTH', message: 'x' } }} />);
    expect(screen.getByRole('note').textContent).toContain('токен отклонён (401/403)');
    rerender(<SearchLlmPanel info={{ status: 'skipped' }} />);
    expect(container.firstChild).toBeNull();
    rerender(<SearchLlmPanel info={{ status: 'off' }} />);
    expect(container.firstChild).toBeNull();
  });
});

describe('SearchResultCard: автор и корень/ответ', () => {
  it('инициал, бейдж «Тема», время без пустых span', () => {
    const h = hit('m1', { author: 'Анна Иванова', author_username: 'anna', author_initial: 'А', is_root: true });
    const { container } = render(<SearchResultCard threadId="t" title="T" hits={[h]} onSelectHit={() => {}} />);
    expect(screen.getByTestId('search-hit-avatar').textContent).toBe('А');
    expect(screen.getByText('Анна Иванова')).toBeTruthy();
    expect(screen.getByTestId('search-hit-kind').textContent).toBe('Тема');
    expect(container.querySelector('time')).toBeTruthy();
    expect(Array.from(container.querySelectorAll('span')).filter((s) => !s.textContent && !s.children.length && !s.className)).toHaveLength(0);
  });

  it('бот — SVG-иконка; незагруженный автор — приглушённо и инициал «?»', () => {
    const bot = hit('b1', { author: 'Мониторинг', is_bot: true, is_root: false });
    const { container, rerender } = render(<SearchResultCard threadId="t" title="T" hits={[bot]} onSelectHit={() => {}} />);
    expect(screen.getByTestId('search-hit-avatar').querySelector('svg')).toBeTruthy();
    expect(screen.getByTestId('search-hit-kind').textContent).toBe('Ответ');
    rerender(<SearchResultCard threadId="t" title="T" hits={[hit('u1', { hydrate_state: 'unresolved' })]} onSelectHit={() => {}} />);
    expect(screen.getByTestId('search-hit-unresolved').textContent).toBe('Автор не загружен');
    expect(screen.getByTestId('search-hit-avatar').textContent).toBe('?');
    expect(container.textContent).not.toMatch(/Неизвестный пользователь/);
  });
});

describe('api/search: llm_* без потерь', () => {
  it('searchMessages пробрасывает llm_error, llm_status, expanded_query, llm_answer, llm_model', async () => {
    clientMock.apiFetch.mockResolvedValueOnce({
      groups: [{ thread_id: 't1', title: 'T', channel_id: 'c', matches: [{ post_id: 'p1', create_at: TS, is_root: true, match_kind: 'expanded', author_initial: 'Г' }] }],
      hits: [{ post_id: 'p1' }],
      llm_status: 'fallback', llm_answer: null, expanded_query: 'релиз', llm_model: 'm',
      llm_error: { code: 'LLM_AUTH', message: 'токен отклонён' }, llm_fast_mode: true, llm_latency_ms: 66,
    });
    const res = await searchMessages('релиз', { llm: true });
    expect(res).toMatchObject({ llm_status: 'fallback', expanded_query: 'релиз', llm_model: 'm', llm_fast_mode: true, llm_latency_ms: 66, llm_error: { code: 'LLM_AUTH' } });
    expect(res.hits[0]).toMatchObject({ message_id: 'p1', is_root: true, match_kind: 'expanded', author_initial: 'Г' });
    expect(mapSearchMatchToHit({ thread_id: 't' }, { post_id: 'p' }, 0).is_root).toBeUndefined();
  });
});

describe('useSearchState: двухфазный поиск', () => {
  it.each([undefined, {}])('недоступный localStorage (%j) не мешает настройкам и переключению', async (storage) => {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
    settingsMock.fetchLlmSettings.mockResolvedValue({ search_assist_enabled: true });
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    await waitFor(() => expect(hook.current.searchLlm).toBe(true));
    act(() => hook.current.setSearchLlm(false));
    expect(hook.current.searchLlm).toBe(false);
  });

  it('mergeHits сохраняет порядок и добавляет только новые', () => {
    expect(mergeHits([hit('a'), hit('b')], [hit('b'), hit('c')]).map((h) => h.message_id)).toEqual(['a', 'b', 'c']);
  });

  it('FTS (llm=0) показывается до ответа LLM (llm=1); новые хиты — в конец', async () => {
    window.localStorage.setItem(SEARCH_LLM_STORAGE_KEY, '1');
    let finishLlm: (v: SearchMessagesResult) => void = () => {};
    const spy = vi.spyOn(api, 'search').mockImplementation((_q, o) => (o?.llm
      ? new Promise<SearchMessagesResult>((resolveFn) => { finishLlm = resolveFn; })
      : Promise.resolve(result([hit('a'), hit('b')]))));
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    act(() => hook.current.setSearchQuery('деплой'));
    await waitFor(() => expect(hook.current.searchHits.map((h) => h.message_id)).toEqual(['a', 'b']));
    expect(hook.current.searchLoading).toBe(false);
    act(() => hook.current.submitSearchNow()); // UX-v20: LLM — по Enter либо после паузы ввода
    await waitFor(() => expect(hook.current.searchLlmInfo.status).toBe('loading'));
    await waitFor(() => expect(spy.mock.calls.some(([, o]) => o?.llm === true)).toBe(true));
    expect(spy.mock.calls.filter(([, o]) => o?.llm === false)).toHaveLength(1);
    await act(async () => finishLlm(result([hit('b'), hit('x')], { llm_status: 'ok', llm_answer: 'Ответ', expanded_query: 'релиз', llm_model: 'm', llm_fast_mode: true })));
    expect(hook.current.searchHits.map((h) => h.message_id)).toEqual(['a', 'b', 'x']);
    expect(hook.current.searchLlmInfo).toMatchObject({ status: 'ok', answer: 'Ответ', expandedQuery: 'релиз', model: 'm' });
    expect(hook.current.searchFastMode).toBe(true);
  });

  it('LLM выключен: запрос llm=1 не отправляется; ошибка LLM не скрывает FTS', async () => {
    const spy = vi.spyOn(api, 'search').mockImplementation((_q, o) => (o?.llm
      ? Promise.reject(new Error('boom')) : Promise.resolve(result([hit('a')]))));
    const { result: hook } = renderHook(() => useSearchState(undefined, () => {}));
    act(() => hook.current.setSearchQuery('деплой'));
    await waitFor(() => expect(hook.current.searchHits).toHaveLength(1));
    expect(spy.mock.calls.every(([, o]) => o?.llm === false)).toBe(true);
    act(() => hook.current.setSearchLlm(true));
    act(() => hook.current.submitSearchNow());
    await waitFor(() => expect(hook.current.searchLlmInfo.status).toBe('fallback'));
    expect(hook.current.searchLlmInfo.error?.code).toBe('LLM_NETWORK');
    expect(hook.current.searchHits).toHaveLength(1);
    expect(window.localStorage.getItem(SEARCH_LLM_STORAGE_KEY)).toBe('1');
  });

  it('начальное значение берётся из search_assist_enabled, локальный выбор приоритетнее', async () => {
    settingsMock.fetchLlmSettings.mockResolvedValue({ search_assist_enabled: true });
    const first = renderHook(() => useSearchState(undefined, () => {}));
    await waitFor(() => expect(first.result.current.searchLlm).toBe(true));
    first.unmount();
    window.localStorage.setItem(SEARCH_LLM_STORAGE_KEY, '0');
    const second = renderHook(() => useSearchState(undefined, () => {}));
    await act(async () => { await Promise.resolve(); });
    expect(second.result.current.searchLlm).toBe(false);
  });
});

describe('SearchWorkspace', () => {
  const base = { query: 'деплой', llmAssist: true, hits: [hit('a')], llmAnswer: null, visitedIds: {}, loading: false, error: null, focusSignal: 0, onQueryChange: () => {}, onLlmAssistChange: () => {}, onSelectHit: () => {} };

  it('при переданном llmAvailable внутренний useLlmAvailability не вызывается', () => {
    render(<SearchWorkspace {...base} llmAvailable llm={{ status: 'loading' }} />);
    expect(availabilitySpy).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/анализирует/);
    expect(screen.getAllByTestId('search-group')).toHaveLength(1);
  });

  it('без llmAvailable доступность берётся из хука; FTS не скрывается при fallback', () => {
    render(<SearchWorkspace {...base} llm={{ status: 'fallback', error: { code: 'LLM_TIMEOUT', message: '' } }} />);
    expect(availabilitySpy).toHaveBeenCalled();
    expect(screen.getByRole('note').textContent).toContain('превышено время ожидания');
    expect(screen.getAllByTestId('search-group')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('Поисковый запрос'), { target: { value: 'x' } });
  });
});

describe('CSS и ратчет REQ-03', () => {
  const css = (rel: string) => readFileSync(resolve(SRC, rel), 'utf8');
  const lines = (text: string) => text.replace(/\n$/, '').split('\n').length;

  it('Corner Anchoring: .search-group .search-hit, нет конфликтующего .search-group button', () => {
    expect(css('styles/search.css')).toMatch(/\.search-group \.search-hit\s*\{[^}]*align-items:\s*stretch/);
    expect(css('styles/search.css')).toMatch(/\.search-group button:not\(\.search-hit\)/);
    expect(css('side-panel.css')).not.toMatch(/\.search-(group|hit|llm|results|controls)/);
  });

  it('лимиты LOC', () => {
    expect(lines(css('side-panel.css'))).toBeLessThanOrEqual(290);
    expect(lines(css('styles/search-card.css'))).toBeLessThanOrEqual(150);
    expect(lines(css('styles/search-llm.css'))).toBeLessThanOrEqual(150);
    expect(lines(readFileSync(resolve(SRC, 'hooks/useThreadSession.ts'), 'utf8'))).toBeLessThanOrEqual(275);
  });

  it('search-invariants: нарушений нет', async () => {
    const mod = await import(/* @vite-ignore */ pathToFileURL(resolve(ROOT, 'scripts/lib/search-invariants.mjs')).href);
    expect(mod.check(ROOT)).toEqual([]);
  });

  it('header.topbar не содержит кнопок (Minimal Chrome не затронут)', () => {
    expect(readFileSync(resolve(SRC, 'components/SearchLlmPanel.tsx'), 'utf8')).not.toMatch(/<button/);
  });
});
