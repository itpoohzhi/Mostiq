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

it('автозаполнение ограничено тремя страницами до выхода из зоны', () => {
  vi.stubGlobal('IntersectionObserver', Observer);
  const load = vi.fn();
  const view = render(<View load={load} />);
  for (let count = 1; count <= 4; count++) {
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
  expect(thread).toContain('feed-load-after-sentinel');
  expect(thread).toContain('llmAvailable={props.llmAvailable}');
});
