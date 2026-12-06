// AD-002 (REQ-02, REQ-07): чистая модель NavTabs без DOM/React.
// Порядок: Лента | Каналы | Треды | @Упоминания | Активные | ToDo | Поиск.
// Покрывается unit-тестами без моков DOM; константы ширины используются и в NavTabs.tsx.
import { TABS, type TabKey } from '../../api/types';
import type { NavMode } from '../../hooks/useThreadSession';

export interface NavItem {
  key: string;
  label: string;
  isDividerBefore: boolean;
  isChannels: boolean;
  active: boolean;
  badge?: number;
  testId?: string;
  onSelect: () => void;
}

export const TAB_GAP = 8, DIVIDER_W = 17, MORE_BTN_W = 80, TABS_PAD_X = 32;

export interface BuildNavItemsArgs {
  value: TabKey;
  navMode: NavMode;
  onChange: (tab: TabKey) => void;
  onToggleChannels?: () => void;
  onOpenSearch?: () => void;
  onOpenFeed?: () => void;
  todoCount?: number;
}

export const DEFAULT_UI_TAB: TabKey = 'mentions';
export const DEFAULT_THREADS_MODE = 'all_threads' as const;
export const DEFAULT_CRT_TAB = 'all' as const;
export function normalizeThreadsMode(raw?: string | null): 'all_threads' | 'crt' {
  return raw === 'crt' ? 'crt' : DEFAULT_THREADS_MODE;
}
export function normalizeUiTab(raw?: string | null): TabKey {
  if (raw === 'pinned') return 'todo';
  return TABS.find((tab) => tab.key === raw)?.key ?? DEFAULT_UI_TAB;
}

/** Порядок: Лента -> Каналы -> TABS -> Поиск. */
export function buildNavItems(args: BuildNavItemsArgs): NavItem[] {
  const { value, navMode, onChange, onToggleChannels, onOpenSearch } = args;
  const hasChannels = Boolean(onToggleChannels);
  const items: NavItem[] = [];
  if (args.onOpenFeed) items.push({ key: 'feed', label: 'Лента', isDividerBefore: false, isChannels: false, active: navMode === 'feed', testId: 'nav-tab-feed', onSelect: args.onOpenFeed });
  if (onToggleChannels) {
    items.push({
      key: 'channels',
      label: 'Каналы',
      isDividerBefore: false,
      isChannels: true,
      active: navMode === 'channels',
      testId: 'toggle-channels-btn',
      onSelect: onToggleChannels,
    });
  }
  TABS.forEach((t, idx) => {
    items.push({
      key: t.key,
      label: t.label,
      isDividerBefore: hasChannels && idx === 0,
      isChannels: false,
      active: navMode === 'inbox' && value === t.key,
      badge: t.key === 'todo' && args.todoCount && args.todoCount > 0 ? args.todoCount : undefined,
      testId: `nav-tab-${t.key}`,
      onSelect: () => onChange(t.key),
    });
  });
  if (onOpenSearch) {
    items.push({
      key: 'search',
      label: 'Поиск',
      isDividerBefore: items.length > 0,
      isChannels: false,
      active: navMode === 'search',
      testId: 'nav-tab-search',
      onSelect: onOpenSearch,
    });
  }
  return items;
}

export const estWidth = (item: NavItem, widths: Record<string, number>): number =>
  widths[item.key] || Math.max(76, item.label.length * 8 + 20);

/** Активная вкладка всегда видима; остальные — пока хватает бюджета под «Ещё ▾». */
export function partitionTabs(
  items: NavItem[],
  availableWidth: number,
  widths: Record<string, number>,
): { visible: NavItem[]; overflow: NavItem[] } {
  if (availableWidth <= 0 || items.length === 0) return { visible: items, overflow: [] };
  const totalWidth = items.reduce(
    (sum, item, idx) => sum + estWidth(item, widths) + (idx > 0 ? TAB_GAP : 0) + (item.isDividerBefore ? DIVIDER_W : 0),
    0,
  );
  if (totalWidth <= availableWidth) return { visible: items, overflow: [] };
  const budget = Math.max(0, availableWidth - MORE_BTN_W - TAB_GAP);
  const activeIdx = Math.max(0, items.findIndex((item) => item.active));
  const chosen = new Set<number>([activeIdx]);
  let used = estWidth(items[activeIdx], widths);
  for (let i = 0; i < items.length; i += 1) {
    if (i === activeIdx) continue;
    const extra = estWidth(items[i], widths) + TAB_GAP + (items[i].isDividerBefore ? DIVIDER_W : 0);
    if (used + extra <= budget) { chosen.add(i); used += extra; } else break;
  }
  return { visible: items.filter((_, i) => chosen.has(i)), overflow: items.filter((_, i) => !chosen.has(i)) };
}

/** Roving tabindex: ArrowRight/ArrowLeft/Home/End, иначе null (клавиша не наша). */
export const nextTabIndex = (key: string, i: number, n: number): number | null =>
  key === 'ArrowRight' ? (i + 1) % n
    : key === 'ArrowLeft' ? (i - 1 + n) % n
      : key === 'Home' ? 0
        : key === 'End' ? n - 1
          : null;
