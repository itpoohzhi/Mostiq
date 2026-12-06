// @vitest-environment jsdom
// Wave 0 / REQ-08 (red): ux-contracts §9.3, T-GUI-08.3-08.4. Пустые состояния ThreadList по emptyReason.
// Prod-код не меняется: компонент пока не знает emptyReason/onShowAll, тесты падают по существу.
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThreadList, type ThreadListProps } from './ThreadList';
import { CrtToolbar } from './CrtToolbar';

type Reason = 'all' | 'unreads' | 'favorites' | 'query';
type Filter = 'all' | 'unreads' | 'favorites';

/** Пропсы REQ-08 (emptyReason, onShowAll) пока не входят в ThreadListProps. */
function listProps(extra: Record<string, unknown>) {
  return { threads: [], selectedId: null, onSelect: vi.fn(), ...extra } as unknown as ThreadListProps;
}

const CASES: Array<{ reason: Reason; title: string; hint: string; action?: string }> = [
  { reason: 'all', title: 'Пока нет тредов с ответами', hint: 'Здесь появятся обсуждения, в которых есть хотя бы один ответ.' },
  { reason: 'unreads', title: 'Все треды прочитаны', hint: 'Новые ответы появятся здесь.', action: 'Показать все' },
  { reason: 'favorites', title: 'Нет избранных тредов', hint: 'Добавьте тред в избранное через меню ⋯.', action: 'Показать все' },
  { reason: 'query', title: 'Ничего не найдено по «', hint: 'Проверьте написание или сбросьте фильтр.', action: 'Сбросить фильтр' },
];

function emptyBox(container: HTMLElement, reason: Reason): HTMLElement {
  const box = container.querySelector<HTMLElement>(`aside.thread-list [data-testid="threads-empty"][data-empty-reason="${reason}"]`);
  expect(box, `ожидался [data-testid=threads-empty][data-empty-reason=${reason}] внутри aside.thread-list`).toBeTruthy();
  return box as HTMLElement;
}

afterEach(() => cleanup());

describe('ThreadList: пустые состояния по emptyReason (§9.3)', () => {
  for (const c of CASES) {
    it(`emptyReason=${c.reason}: заголовок, подсказка и действие по контракту`, () => {
      const { container } = render(<ThreadList {...listProps({ emptyReason: c.reason, query: 'infra', onShowAll: vi.fn() })} />);
      const box = emptyBox(container, c.reason);
      const text = box.textContent ?? '';
      expect(text).toContain(c.title);
      expect(text).toContain(c.hint);
      const buttons = box.querySelectorAll('button');
      if (c.action) {
        expect(buttons.length).toBe(1);
        expect(buttons[0]?.textContent).toBe(c.action);
      } else {
        expect(buttons.length).toBe(0);
      }
    });
  }

  it('нет .empty-card и старого текста «Нет тредов в этой вкладке»', () => {
    const { container } = render(<ThreadList {...listProps({ emptyReason: 'unreads', onShowAll: vi.fn() })} />);
    emptyBox(container, 'unreads');
    expect(container.querySelector('.empty-card')).toBeNull();
    expect(container.textContent).not.toContain('Нет тредов в этой вкладке');
  });

  it('при непустом списке пустое состояние не показывается', () => {
    const thread = { id: 't1', title: 'Тред', reply_count: 2 };
    const { container } = render(<ThreadList {...listProps({ threads: [thread], emptyReason: 'all' })} />);
    expect(container.querySelector('[data-testid="threads-empty"]')).toBeNull();
  });
});

/** Родитель из App: фильтр вкладок определяет emptyReason, «Показать все» переключает на «Все». */
function Harness({ initial }: { initial: Filter }) {
  const [filter, setFilter] = useState<Filter>(initial);
  return (
    <>
      <CrtToolbar
        statusText="" refreshing={false} threadsMode="crt" onRefresh={vi.fn()} onToggleMode={vi.fn()}
        filter={filter} onFilterChange={setFilter}
      />
      <ThreadList {...listProps({ emptyReason: filter, onShowAll: () => setFilter('all') })} />
    </>
  );
}

describe('ThreadList: «Показать все» (T-GUI-08.4)', () => {
  it('в unreads переключает aria-selected на вкладку «Все»', () => {
    const { container } = render(<Harness initial="unreads" />);
    expect(screen.getByRole('tab', { name: 'Непрочитанные' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(emptyBox(container, 'unreads').querySelector('button') as HTMLElement);
    expect(screen.getByRole('tab', { name: 'Все' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Непрочитанные' }).getAttribute('aria-selected')).toBe('false');
    emptyBox(container, 'all');
  });

  it('в favorites «Показать все» тоже возвращает на «Все»', () => {
    const { container } = render(<Harness initial="favorites" />);
    fireEvent.click(emptyBox(container, 'favorites').querySelector('button') as HTMLElement);
    expect(screen.getByRole('tab', { name: 'Все' }).getAttribute('aria-selected')).toBe('true');
  });
});
