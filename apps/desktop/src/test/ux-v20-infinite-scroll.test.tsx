import { readFileSync } from 'node:fs';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAutoLoadBottom } from '../hooks/useAutoLoadBottom';

let notify: (visible: boolean) => void;
class Observer {
  constructor(callback: IntersectionObserverCallback) {
    notify = (visible) => callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
  observe = vi.fn(); disconnect = vi.fn();
}
function View({ load, loading = false, hasMore = true, count = 1 }: { load: () => void; loading?: boolean; hasMore?: boolean; count?: number }) {
  const ref = useAutoLoadBottom({ onLoadMore: load, hasMore, loadingMore: loading, itemCount: count });
  return <div ref={ref} data-testid="edge" role="status">{loading ? 'Загрузка…' : null}</div>;
}
afterEach(() => vi.unstubAllGlobals());

it('один запрос пока предыдущий не завершён, остановка на hasMore=false', () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn();
  const view = render(<View load={load} />);
  act(() => { notify(true); notify(true); });
  expect(load).toHaveBeenCalledTimes(1);
  view.rerender(<View load={load} loading />);
  act(() => notify(true));
  expect(load).toHaveBeenCalledTimes(1);
  view.rerender(<View load={load} count={2} />);
  act(() => notify(true));
  expect(load).toHaveBeenCalledTimes(2);
  view.rerender(<View load={load} hasMore={false} count={3} />);
  act(() => notify(true));
  expect(load).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('edge').querySelector('button')).toBeNull();
});

it('fallback без IO срабатывает и не зацикливается при неизменном числе записей', async () => {
  vi.stubGlobal('IntersectionObserver', undefined);
  const load = vi.fn();
  const view = render(<View load={load} />);
  await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  view.rerender(<View load={load} loading />);
  view.rerender(<View load={load} />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(load).toHaveBeenCalledTimes(1);
});

it('рост числа записей сохраняет лимит трёх страниц до выхода из viewport', () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn();
  const view = render(<View load={load} />);
  for (let count = 1; count <= 6; count++) {
    view.rerender(<View load={load} count={count} />);
    act(() => notify(true));
  }
  expect(load).toHaveBeenCalledTimes(3);
  act(() => { notify(false); notify(true); });
  expect(load).toHaveBeenCalledTimes(4);
});

it('внешний маркер треда учитывает реальный нижний край MessageFeed', () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn();
  const previous = (node: HTMLDivElement) => node.previousElementSibling as HTMLElement | null;
  function ThreadEdge() {
    const ref = useAutoLoadBottom({ hasMore: true, onLoadMore: load, getScrollElement: previous });
    return <><div data-testid="scroll" /><div ref={ref} /></>;
  }
  render(<ThreadEdge />);
  const scroll = screen.getByTestId('scroll');
  Object.defineProperties(scroll, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } });
  act(() => notify(true));
  expect(load).not.toHaveBeenCalled();
  scroll.scrollTop = 400;
  fireEvent.scroll(scroll);
  expect(load).toHaveBeenCalledTimes(1);
});

it('на трёх поверхностях удалены кнопки и сохранена проводка LLM', () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
  const app = read('../App.tsx');
  const list = read('../components/nav/ThreadList.tsx');
  const feed = read('../components/feed/GlobalFeedView.tsx');
  const thread = read('../components/feed/ThreadOrContext.tsx');
  expect(app).not.toContain('threads-load-more-btn');
  expect(thread).not.toContain('feed-load-after-btn');
  for (const source of [app, feed, thread]) expect(source).not.toMatch(/Загрузить ещё|Загрузить новее/);
  expect(list).toContain('threads-load-more-sentinel');
  expect(feed).toContain('global-feed-load-more-sentinel');
  // UX-v21: общая лента — новые внизу, история подгружается сверху (сентинел перед треком, без кнопок).
  expect(feed).toContain('useAutoLoadTop');
  expect(feed).not.toContain('useAutoLoadBottom');
  expect(feed.indexOf('global-feed-load-more-sentinel')).toBeLessThan(feed.indexOf('className="global-feed-track"'));
  expect(thread).toContain('feed-load-after-sentinel');
  expect(thread).toContain('llmAvailable={props.llmAvailable}');
});

it('ошибка допускает повтор после выхода и входа без изменения itemCount', async () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  render(<View load={load} />);
  await act(async () => notify(true));
  act(() => notify(true));
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { notify(false); notify(true); });
  expect(load).toHaveBeenCalledTimes(2);
});

it('выход и вход в край не дублирует незавершённый запрос', async () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  let finish!: () => void;
  const load = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  render(<View load={load} />);
  act(() => { notify(true); notify(false); notify(true); });
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  act(() => { notify(false); notify(true); });
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => finish());
});

it('прокрутка контейнера восстанавливает загрузку после ошибки без нового itemCount', async () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  function ScrollView() {
    const ref = useAutoLoadBottom({ hasMore: true, onLoadMore: load });
    return <div data-testid="container" style={{ overflowY: 'auto' }}><div ref={ref} /></div>;
  }
  render(<ScrollView />);
  const scroll = screen.getByTestId('container');
  Object.defineProperties(scroll, { clientHeight: { value: 100 }, scrollHeight: { value: 500 } });
  scroll.scrollTop = 400;
  await act(async () => notify(true));
  expect(load).toHaveBeenCalledTimes(1);
  scroll.scrollTop = 0;
  fireEvent.scroll(scroll);
  expect(load).toHaveBeenCalledTimes(1);
  scroll.scrollTop = 400;
  await act(async () => fireEvent.scroll(scroll));
  expect(load).toHaveBeenCalledTimes(2);
});

it('scroll вдали от низа не загружает, у низа загружает один раз', () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn();
  function ScrollView() {
    const ref = useAutoLoadBottom({ hasMore: true, onLoadMore: load });
    return <div data-testid="container" style={{ overflowY: 'auto' }}><div ref={ref} /></div>;
  }
  render(<ScrollView />);
  const scroll = screen.getByTestId('container');
  Object.defineProperties(scroll, { clientHeight: { value: 300 }, scrollHeight: { value: 1000 } });
  fireEvent.scroll(scroll);
  expect(load).not.toHaveBeenCalled();
  scroll.scrollTop = 680;
  fireEvent.scroll(scroll);
  scroll.scrollTop = 700;
  fireEvent.scroll(scroll);
  fireEvent.scroll(scroll);
  expect(load).toHaveBeenCalledTimes(1);
});

it('loadingMore=false освобождает зависший promise для следующей страницы', () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn(() => new Promise<void>(() => {}));
  const view = render(<View load={load} />);
  act(() => notify(true));
  view.rerender(<View load={load} loading />);
  view.rerender(<View load={load} count={2} />);
  act(() => notify(true));
  expect(load).toHaveBeenCalledTimes(2);
});
