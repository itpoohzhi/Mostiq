import { useRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStickToBottom, type StickToBottom } from '../hooks/useStickToBottom';
import { JumpToBottomPill } from '../components/feed/FeedExtras';

interface HarnessProps { totalSize: number; api: { current: StickToBottom | null }; focusPostId?: string | null }
function Harness({ totalSize, api, focusPostId = null }: HarnessProps) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useStickToBottom({ scrollRef: ref, totalSize, itemCount: 3, resetKey: 'feed', focusPostId });
  api.current = stick;
  return (
    <div ref={ref} data-testid="scroll" onScroll={stick.handleScroll}>
      <JumpToBottomPill visible={!stick.pinned || stick.unreadCount > 0} unreadCount={stick.unreadCount} onClick={stick.scrollToBottom} />
    </div>
  );
}

let height = 1000;
const api = { current: null as StickToBottom | null };
const scrollEl = () => screen.getByTestId('scroll') as HTMLDivElement;
const pill = () => screen.queryByTestId('jump-to-bottom-pill');

beforeEach(() => {
  height = 1000;
  api.current = null;
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe('UX-v21: useStickToBottom', () => {
  it('SSE-append при pinned сразу прилипает к низу без смены scrollNonce', () => {
    render(<Harness totalSize={100} api={api} />);
    expect(scrollEl().scrollTop).toBe(1000);
    height = 1500;
    act(() => api.current!.onAppend(1, { own: false }));
    expect(scrollEl().scrollTop).toBe(1500);
    expect(pill()).toBeNull();
  });

  it('при unpinned копит unread и показывает «↓ N новых», позицию не двигает', () => {
    render(<Harness totalSize={100} api={api} />);
    fireEvent.wheel(scrollEl(), { deltaY: -120 });
    scrollEl().scrollTop = 300;
    expect(pill()?.textContent).toBe('↓ К новым');
    height = 1400;
    act(() => api.current!.onAppend(2, { own: false }));
    expect(pill()?.textContent).toBe('↓ 2 новых');
    expect(pill()?.getAttribute('data-feed-unread-pill')).toBe('true');
    expect(scrollEl().scrollTop).toBe(300);
    fireEvent.click(pill()!);
    expect(scrollEl().scrollTop).toBe(1400);
    expect(pill()).toBeNull();
  });

  it('own=true прилипает к низу даже при unpinned', () => {
    render(<Harness totalSize={100} api={api} />);
    fireEvent.wheel(scrollEl(), { deltaY: -50 });
    scrollEl().scrollTop = 300;
    height = 1600;
    act(() => api.current!.onAppend(1, { own: true }));
    expect(scrollEl().scrollTop).toBe(1600);
    expect(api.current!.pinned).toBe(true);
    expect(api.current!.unreadCount).toBe(0);
  });

  it('рост totalSize при pinned прилипает к низу и не отвязывает', () => {
    const view = render(<Harness totalSize={100} api={api} />);
    height = 1300;
    view.rerender(<Harness totalSize={300} api={api} />);
    expect(scrollEl().scrollTop).toBe(1300);
    height = 1700;
    view.rerender(<Harness totalSize={700} api={api} />);
    expect(scrollEl().scrollTop).toBe(1700);
    expect(api.current!.pinned).toBe(true);
    expect(pill()).toBeNull();
  });

  it('программный скролл не отвязывает, пользовательский вверх > 80px — отвязывает', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    render(<Harness totalSize={100} api={api} />);
    height = 2000;
    scrollEl().scrollTop = 500;
    fireEvent.scroll(scrollEl());
    expect(api.current!.pinned).toBe(true);
    vi.setSystemTime(Date.now() + 500);
    scrollEl().scrollTop = 200;
    fireEvent.scroll(scrollEl());
    expect(api.current!.pinned).toBe(false);
    expect(pill()?.textContent).toBe('↓ К новым');
    scrollEl().scrollTop = 1800;
    fireEvent.scroll(scrollEl());
    expect(api.current!.pinned).toBe(true);
  });

  it('после открытия прилипает по кадрам, пока totalSize не стабилен 2 кадра', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    render(<Harness totalSize={100} api={api} />);
    for (const next of [1400, 1600, 1800]) {
      height = next;
      act(() => { frames.shift()!(0); });
      expect(scrollEl().scrollTop).toBe(next);
    }
    expect(frames).toHaveLength(0);
    height = 2200;
    expect(scrollEl().scrollTop).toBe(1800);
  });

  it('settle отменяется скроллом вверх и при focusPostId', () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    render(<Harness totalSize={100} api={api} />);
    fireEvent.wheel(scrollEl(), { deltaY: -10 });
    height = 1400;
    act(() => { frames.shift()?.(0); });
    expect(scrollEl().scrollTop).toBe(1000);
    expect(frames).toHaveLength(0);
    cleanup();
    height = 1000;
    render(<Harness totalSize={100} api={api} focusPostId="p1" />);
    expect(frames).toHaveLength(0);
    expect(scrollEl().scrollTop).toBe(0);
    expect(pill()?.textContent).toBe('↓ К новым');
  });
});

describe('UX-v21: JumpToBottomPill', () => {
  it('«↓ N новых» при unread и «↓ К новым» без; direction=up сохраняет стрелку', () => {
    const view = render(<JumpToBottomPill visible unreadCount={3} direction="down" onClick={vi.fn()} />);
    expect(screen.getByTestId('jump-to-bottom-pill').textContent).toBe('↓ 3 новых');
    view.rerender(<JumpToBottomPill visible unreadCount={0} direction="down" onClick={vi.fn()} />);
    expect(screen.getByTestId('jump-to-bottom-pill').textContent).toBe('↓ К новым');
    expect(screen.getByTestId('jump-to-bottom-pill').hasAttribute('data-feed-unread-pill')).toBe(false);
    view.rerender(<JumpToBottomPill visible unreadCount={0} direction="up" onClick={vi.fn()} />);
    expect(screen.getByTestId('jump-to-bottom-pill').textContent).toBe('↑ К новым');
  });
});
