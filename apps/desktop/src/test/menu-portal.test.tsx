import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DotMenu, type MenuItem } from '../components/menu/DotMenu';
import { popoverManager } from '../components/menu/popoverManager';
import { computeAnchoredPosition } from '../components/menu/useAnchoredMenu';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { ChannelRowItem, TopicRowItem } from '../components/nav/ChannelRows';
import type { ChannelSummary, ThreadSummary } from '../api';

const rect = (left: number, top: number, width: number, height: number): DOMRect =>
  ({ x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) }) as DOMRect;

function menuItems(onSelect = vi.fn(), onDisabled = vi.fn()): MenuItem[] {
  return [
    { id: 'first', label: 'Первый', onSelect },
    { id: 'locked', label: 'Недоступно', disabled: true, reason: 'Нет цели', nextStep: 'Выберите тред', onSelect: onDisabled },
    { id: 'more', label: 'Ещё', children: [{ id: 'child', label: 'Дочерний', onSelect }] },
    { id: 'last', label: 'Последний', onSelect },
  ];
}

function renderMenu(items = menuItems()) {
  const view = render(
    <div data-testid="clipped-host" style={{ overflow: 'hidden', transform: 'translateZ(0)' }}>
      <DotMenu items={items} label="Меню строки" testId="row-menu" />
    </div>,
  );
  return { ...view, trigger: screen.getByTestId('row-menu') };
}

function expectFocusedItem(id: string): HTMLElement {
  const item = screen.getByTestId(`menu-item-${id}`);
  expect(document.activeElement).toBe(item);
  return item;
}

function expectViewportPadding(box: { left: number; top: number; right: number; bottom: number }, w: number, h: number) {
  expect(box.left).toBeGreaterThanOrEqual(8);
  expect(box.top).toBeGreaterThanOrEqual(8);
  expect(w - box.right).toBeGreaterThanOrEqual(8);
  expect(h - box.bottom).toBeGreaterThanOrEqual(8);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  popoverManager.reset();
  document.getElementById('mostiq-menu-layer')?.remove();
  document.documentElement.style.removeProperty('--z-menu');
  document.documentElement.style.removeProperty('--z-submenu');
});

describe('DotMenu: body portal, viewport geometry and layered keyboard behavior', () => {
  it('монтирует role=menu в #mostiq-menu-layer под document.body вне clipping/transform контейнера', () => {
    const { container, trigger } = renderMenu();
    fireEvent.click(trigger);
    const layer = document.getElementById('mostiq-menu-layer');
    const menu = screen.getByRole('menu', { name: 'Меню строки' });
    const host = screen.getByTestId('clipped-host');
    expect(layer?.parentElement).toBe(document.body);
    expect(menu.parentElement).toBe(layer);
    expect(container.querySelector('[data-testid="clipped-host"]')?.contains(menu)).toBe(false);
    expect(host.style.overflow).toBe('hidden');
    expect(host.style.transform).toBe('translateZ(0)');
    expectFocusedItem('first');
  });

  it('флипает меню нижней строки при ограниченном viewport с отступами >= 8px', () => {
    vi.stubGlobal('innerWidth', 640);
    vi.stubGlobal('innerHeight', 480);
    const { trigger } = renderMenu();
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(rect(604, 438, 24, 24));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('dot-menu') ? rect(0, 0, 220, 200) : rect(0, 0, 0, 0);
    });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu');
    expect(menu.dataset.placement).toBe('top-end');
    const left = Number.parseFloat(menu.style.left);
    const top = Number.parseFloat(menu.style.top);
    expectViewportPadding({ left, top, right: left + 220, bottom: top + 200 }, 640, 480);
    const computed = computeAnchoredPosition({ triggerRect: rect(604, 438, 24, 24), menuSize: { width: 220, height: 200 }, viewport: { width: 640, height: 480 }, placement: 'bottom-end' });
    expect(computed.flippedY).toBe(true);
    expect({ left: computed.left, top: computed.top }).toEqual({ left, top });
    expectViewportPadding({ left: computed.left, top: computed.top, right: computed.left + 220, bottom: computed.top + 200 }, 640, 480);
  });

  it('поддерживает Arrow/Home/End, submenu z-index выше меню и двухшаговый Escape с возвратом фокуса', () => {
    document.documentElement.style.setProperty('--z-menu', '60');
    document.documentElement.style.setProperty('--z-submenu', '70');
    const { trigger } = renderMenu();
    fireEvent.click(trigger);
    const root = screen.getByRole('menu');
    fireEvent.keyDown(root, { key: 'ArrowDown' }); expectFocusedItem('locked');
    fireEvent.keyDown(root, { key: 'ArrowDown' }); expectFocusedItem('more');
    fireEvent.keyDown(root, { key: 'Home' }); expectFocusedItem('first');
    fireEvent.keyDown(root, { key: 'End' }); expectFocusedItem('last');
    fireEvent.keyDown(root, { key: 'ArrowUp' }); const parent = expectFocusedItem('more');
    fireEvent.keyDown(root, { key: 'ArrowRight' });
    const submenu = screen.getByTestId('dot-submenu');
    expectFocusedItem('child');
    expect(root.style.zIndex).toBe('var(--z-menu)');
    expect(submenu.style.zIndex).toBe('var(--z-submenu)');
    const rootZ = Number(getComputedStyle(document.documentElement).getPropertyValue('--z-menu'));
    const subZ = Number(getComputedStyle(document.documentElement).getPropertyValue('--z-submenu'));
    expect(subZ).toBeGreaterThan(rootZ);
    fireEvent.keyDown(submenu, { key: 'Escape' });
    expect(screen.queryByTestId('dot-submenu')).toBeNull();
    expect(screen.getByRole('menu')).toBe(root);
    expect(document.activeElement).toBe(parent);
    fireEvent.keyDown(root, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('aria-disabled пункт доступен стрелками, показывает причину и строго no-op на click/Enter/Space', () => {
    const onSelect = vi.fn();
    const onDisabled = vi.fn();
    renderMenu(menuItems(onSelect, onDisabled));
    fireEvent.click(screen.getByTestId('row-menu'));
    const root = screen.getByRole('menu');
    fireEvent.keyDown(root, { key: 'ArrowDown' });
    const disabled = expectFocusedItem('locked');
    expect(disabled.getAttribute('aria-disabled')).toBe('true');
    expect(disabled.textContent).toContain('Нет цели');
    expect(disabled.textContent).toContain('Выберите тред');
    fireEvent.click(disabled);
    fireEvent.keyDown(root, { key: 'Enter' });
    fireEvent.keyDown(root, { key: ' ' });
    expect(onDisabled).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBe(root);
    expect(document.activeElement).toBe(disabled);
  });

  it('ThreadRow и ChannelRows содержат 0 вложенных button', () => {
    const thread = { id: 'thread-1', title: 'Обсуждение', preview: 'Текст', channel_name: 'general' } as ThreadSummary;
    const channel = { id: 'channel-1', type: 'O', name: 'general', display_name: 'General', threads_count: 1, unread_count: 0 } as ChannelSummary;
    const { container } = render(<>
      <ThreadRowItem thread={thread} selected={false} onSelect={vi.fn()} />
      <ChannelRowItem channel={channel} isDm={false} onSelect={vi.fn()} />
      <TopicRowItem topic={thread} selected={false} onSelect={vi.fn()} rightActionSlot={<DotMenu items={menuItems()} label="Меню топика" />} />
    </>);
    expect(container.querySelectorAll('button button')).toHaveLength(0);
    expect(container.querySelectorAll('.rail-row__open button')).toHaveLength(0);
    expect(container.querySelectorAll('.rail-row__actions > button.dot-trigger')).toHaveLength(3);
  });
});
