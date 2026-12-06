// @vitest-environment jsdom
// UX-v20 REQ-02: умный триггер LLM-поиска (FTS 225 мс → LLM по Enter / паузе 1100 мс), IME, нормализация, отмена, UI.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { SearchMessagesResult } from '../api/searchTypes';
import SearchLlmPanel from '../components/SearchLlmPanel';
import SearchWorkspace, { type SearchHitItem } from '../components/SearchWorkspace';
import { useSearchState } from '../hooks/useSearchState';
import { FTS_DEBOUNCE_MS, LLM_IDLE_MS } from '../hooks/useLlmSearchTrigger';
import { normalizeSearchQuery, searchQueryKey } from '../lib/searchQueryKey';

const settingsMock = vi.hoisted(() => ({ fetchLlmSettings: vi.fn() }));
vi.mock('../api/settings', async (orig) => ({ ...(await orig<typeof import('../api/settings')>()), ...settingsMock }));

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hit = (id: string): SearchHitItem => ({ thread_id: `t-${id}`, thread_title: `Тред ${id}`, message_id: id, snippet: id, ts: 1 });
const ok = (hits: SearchHitItem[] = []): SearchMessagesResult => ({ hits, llm_answer: 'Ответ', llm_status: 'ok' });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  const store = new Map<string, string>([['mostiq.search.llm', '1']]);
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      get length() { return store.size; }, key: (i: number) => Array.from(store.keys())[i] ?? null,
      getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); }, clear: () => store.clear(),
    } satisfies Storage,
  });
  settingsMock.fetchLlmSettings.mockResolvedValue({ search_assist_enabled: true });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

function setup(llmAvailable = true) {
  const calls: Array<{ q: string; llm: boolean; signal?: AbortSignal }> = [];
  vi.spyOn(api, 'search').mockImplementation(async (q, o) => { calls.push({ q, llm: Boolean(o?.llm), signal: o?.signal }); return ok([hit('a')]); });
  const hook = renderHook(({ available }) => useSearchState(undefined, () => {}, available), { initialProps: { available: llmAvailable } });
  const llmCalls = () => calls.filter((c) => c.llm);
  const ftsCalls = () => calls.filter((c) => !c.llm);
  return { ...hook, calls, llmCalls, ftsCalls };
}

describe('searchQueryKey: нормализация', () => {
  it('обрезает края и схлопывает пробелы вне кавычек, внутри кавычек сохраняет', () => {
    expect(normalizeSearchQuery('  деплой   прод  ')).toBe('деплой прод');
    expect(normalizeSearchQuery('a   "b   c"  d ')).toBe('a "b   c" d');
    expect(normalizeSearchQuery('\t\n')).toBe('');
    expect(normalizeSearchQuery('"foo   ')).toBe('"foo');
  });
  it('хвостовой/лишний пробел не меняет ключ, смена слов — меняет', () => {
    expect(searchQueryKey('деплой ')).toBe(searchQueryKey('деплой'));
    expect(searchQueryKey('деплой   прод')).toBe(searchQueryKey('деплой прод'));
    expect(searchQueryKey('деплой')).not.toBe(searchQueryKey('деплой прод'));
  });
});

describe('useSearchState: фаза 1 (FTS)', () => {
  it(`FTS стартует через ${FTS_DEBOUNCE_MS} мс, минимум 2 символа, без llm=1`, async () => {
    const { result, ftsCalls, llmCalls } = setup();
    act(() => result.current.setSearchQuery('д'));
    await tick(FTS_DEBOUNCE_MS + 50);
    expect(ftsCalls()).toHaveLength(0);
    act(() => result.current.setSearchQuery('де'));
    await tick(FTS_DEBOUNCE_MS - 1);
    expect(ftsCalls()).toHaveLength(0);
    await tick(1);
    expect(ftsCalls()).toHaveLength(1);
    expect(llmCalls()).toHaveLength(0);
  });
});

describe('useSearchState: фаза 2 (LLM)', () => {
  it(`idle-пауза: LLM стартует ровно через ${LLM_IDLE_MS} мс после последнего ввода; ввод перезапускает таймер`, async () => {
    const { result, llmCalls } = setup();
    act(() => result.current.setSearchQuery('деплой'));
    expect(result.current.llmPendingInput).toBe(true);
    await tick(LLM_IDLE_MS - 100);
    act(() => result.current.setSearchQuery('деплой прод'));
    await tick(LLM_IDLE_MS - 1);
    expect(llmCalls()).toHaveLength(0);
    await tick(1);
    expect(llmCalls().map((c) => c.q)).toEqual(['деплой прод']);
    expect(result.current.llmPendingInput).toBe(false);
  });

  it('Enter (submitSearchNow) запускает LLM немедленно, без ожидания паузы', async () => {
    const { result, llmCalls } = setup();
    act(() => result.current.setSearchQuery('деплой'));
    act(() => result.current.submitSearchNow());
    await tick(0);
    expect(llmCalls()).toHaveLength(1);
    await tick(LLM_IDLE_MS * 3);
    expect(llmCalls()).toHaveLength(1); // idle-таймер второй раз не стреляет
  });

  it('хвостовые/лишние пробелы не перезапускают ни LLM, ни FTS; Enter на том же запросе — no-op', async () => {
    const { result, llmCalls, ftsCalls } = setup();
    act(() => result.current.setSearchQuery('деплой'));
    await tick(LLM_IDLE_MS + 50);
    expect(llmCalls()).toHaveLength(1);
    act(() => result.current.setSearchQuery('деплой '));
    act(() => result.current.setSearchQuery('деплой  '));
    act(() => result.current.submitSearchNow());
    await tick(LLM_IDLE_MS * 3);
    expect(llmCalls()).toHaveLength(1);
    expect(ftsCalls()).toHaveLength(1);
    expect(result.current.llmPendingInput).toBe(false);
  });

  it('короче 3 символов LLM не запускается (даже по Enter), FTS работает с 2', async () => {
    const { result, llmCalls, ftsCalls } = setup();
    act(() => result.current.setSearchQuery('де'));
    act(() => result.current.submitSearchNow());
    await tick(LLM_IDLE_MS * 2);
    expect(llmCalls()).toHaveLength(0);
    expect(ftsCalls()).toHaveLength(1);
    expect(result.current.llmPendingInput).toBe(false);
  });

  it('IME-композиция блокирует idle и Enter; после compositionend таймер идёт заново', async () => {
    const { result, llmCalls } = setup();
    act(() => result.current.setComposing(true));
    act(() => result.current.setSearchQuery('деплой'));
    act(() => result.current.submitSearchNow());
    await tick(LLM_IDLE_MS * 3);
    expect(llmCalls()).toHaveLength(0);
    expect(result.current.llmPendingInput).toBe(true);
    act(() => result.current.setComposing(false));
    await tick(LLM_IDLE_MS - 1);
    expect(llmCalls()).toHaveLength(0);
    await tick(1);
    expect(llmCalls()).toHaveLength(1);
  });

  it('LLM недоступен: ни одного llm=1 запроса, pending не показывается; галочка пользователя сохранена', async () => {
    const { result, llmCalls, ftsCalls } = setup(false);
    act(() => result.current.setSearchQuery('деплой'));
    act(() => result.current.submitSearchNow());
    await tick(LLM_IDLE_MS * 3);
    expect(llmCalls()).toHaveLength(0);
    expect(ftsCalls()).toHaveLength(1);
    expect(result.current.llmPendingInput).toBe(false);
    expect(result.current.searchLlmInfo.status).toBe('off');
    expect(result.current.searchLlm).toBe(true);
  });

  it('смена запроса во время LLM-запроса отменяет его AbortSignal; повтор того же ключа после ошибки — по Enter', async () => {
    const { result, llmCalls } = setup();
    act(() => result.current.setSearchQuery('деплой'));
    act(() => result.current.submitSearchNow());
    await tick(0);
    const first = llmCalls()[0].signal;
    expect(first?.aborted).toBe(false);
    act(() => result.current.setSearchQuery('релиз'));
    expect(first?.aborted).toBe(true);
    expect(result.current.searchLlmInfo.status).toBe('off');
    vi.mocked(api.search).mockImplementation(async (_q, o) => { if (o?.llm) throw new Error('boom'); return ok(); });
    act(() => result.current.submitSearchNow());
    await tick(0);
    expect(result.current.searchLlmInfo.status).toBe('fallback');
    vi.mocked(api.search).mockImplementation(async () => ok());
    act(() => result.current.submitSearchNow());
    await tick(0);
    expect(result.current.searchLlmInfo.status).toBe('ok');
  });
});

describe('SearchWorkspace: Enter, IME, ожидание, недоступный LLM', () => {
  const base = { query: 'деплой', llmAssist: true, llmAvailable: true, hits: [hit('a')], llmAnswer: null, visitedIds: {}, loading: false, error: null, focusSignal: 0, onQueryChange: () => {}, onLlmAssistChange: () => {}, onSelectHit: () => {} };

  it('Enter вызывает onSubmitSearch; Enter во время IME-композиции и другие клавиши — нет', () => {
    const onSubmitSearch = vi.fn();
    render(<SearchWorkspace {...base} onSubmitSearch={onSubmitSearch} />);
    const input = screen.getByTestId('center-search-input');
    fireEvent.keyDown(input, { key: 'a' });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onSubmitSearch).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSubmitSearch).toHaveBeenCalledTimes(1);
  });

  it('compositionstart/compositionend сообщают onCompositionChange', () => {
    const onCompositionChange = vi.fn();
    render(<SearchWorkspace {...base} onCompositionChange={onCompositionChange} />);
    const input = screen.getByTestId('center-search-input');
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    expect(onCompositionChange.mock.calls).toEqual([[true], [false]]);
  });

  it('llmPendingInput показывает подсказку search-llm-waiting; без него — нет', () => {
    const { rerender } = render(<SearchWorkspace {...base} />);
    expect(screen.queryByTestId('search-llm-waiting')).toBeNull();
    rerender(<SearchWorkspace {...base} llmPendingInput />);
    expect(screen.getByTestId('search-llm-waiting').textContent).toBe('Ожидаю окончания ввода… Нажмите Enter для запуска LLM сразу');
  });

  it('LLM недоступен: чекбокс снят и disabled, подсказка — русская причина (не сырой код), без баннеров', () => {
    render(<SearchWorkspace {...base} llmAvailable={false} llmStatusReason="LLM_TOKEN_MISSING" llmPendingInput llm={{ status: 'fallback', error: { code: 'LLM_NETWORK', message: '' } }} />);
    const box = screen.getByTestId('center-search-llm') as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(box.disabled).toBe(true);
    expect(box.title).toBe('Не задан токен LLM');
    expect(box.title).not.toContain('LLM_TOKEN_MISSING');
    expect(screen.queryByTestId('search-llm-warning')).toBeNull();
    expect(screen.queryByTestId('search-llm-waiting')).toBeNull();
  });

  it('SearchLlmPanel: waiting не заменяет loading; в исходниках панели 0 <button>', () => {
    render(<SearchLlmPanel info={{ status: 'loading' }} pendingInput />);
    expect(screen.queryByTestId('search-llm-waiting')).toBeNull();
    expect(screen.getByTestId('search-llm-loading')).toBeTruthy();
    expect(readFileSync(resolve(SRC, 'components/SearchLlmPanel.tsx'), 'utf8')).not.toMatch(/<button/);
  });
});
