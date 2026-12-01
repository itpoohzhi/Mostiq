import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { TABS, type TabKey } from '../../api';
import { MenuSurface, type MenuActionItem } from '../menu/MenuSurface';

export interface TabsProps {
  value: TabKey; navMode?: 'inbox' | 'channels';
  onChange: (tab: TabKey) => void; onToggleChannels?: () => void;
  searchQuery?: string; searchLlm?: boolean;
  onSearchQueryChange?: (value: string) => void; onSearchLlmChange?: (value: boolean) => void;
  onOpenSearch?: () => void; searchInputRef?: RefObject<HTMLInputElement | null>;
}

interface NavItem { key: string; label: string; isChannels: boolean; active: boolean; testId?: string; onSelect: () => void }
interface TabButtonProps {
  label: string; active: boolean; focusable: boolean; className: string; testId?: string;
  buttonRef: (el: HTMLButtonElement | null) => void; onClick: () => void; onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

const TAB_GAP = 8, DIVIDER_W = 17, MORE_BTN_W = 80, TABS_PAD_X = 32;
const nextTabIndex = (key: string, i: number, n: number) =>
  key === 'ArrowRight' ? (i + 1) % n : key === 'ArrowLeft' ? (i - 1 + n) % n : key === 'Home' ? 0 : key === 'End' ? n - 1 : null;
const estWidth = (item: NavItem, widths: Record<string, number>) => widths[item.key] || Math.max(76, item.label.length * 8 + 20);

function partitionTabs(items: NavItem[], availableWidth: number, widths: Record<string, number>): { visible: NavItem[]; overflow: NavItem[] } {
  if (availableWidth <= 0 || items.length === 0) return { visible: items, overflow: [] };
  const totalWidth = items.reduce((sum, item, idx) => sum + estWidth(item, widths) + (idx > 0 ? TAB_GAP : 0) + (item.isChannels ? DIVIDER_W : 0), 0);
  if (totalWidth <= availableWidth) return { visible: items, overflow: [] };
  const budget = Math.max(0, availableWidth - MORE_BTN_W - TAB_GAP);
  const activeIdx = Math.max(0, items.findIndex((item) => item.active));
  const chosen = new Set<number>([activeIdx]);
  let used = estWidth(items[activeIdx], widths);
  for (let i = 0; i < items.length; i += 1) {
    if (i === activeIdx) continue;
    const extra = estWidth(items[i], widths) + TAB_GAP + (items[i].isChannels ? DIVIDER_W : 0);
    if (used + extra <= budget) { chosen.add(i); used += extra; } else break;
  }
  return { visible: items.filter((_, i) => chosen.has(i)), overflow: items.filter((_, i) => !chosen.has(i)) };
}

function readAvailableWidth(container: HTMLElement | null, searchEl: HTMLElement | null, observed?: number): number {
  const width = observed && observed > 0 ? observed : (container ? (container.clientWidth || Math.round(container.getBoundingClientRect().width)) : 0);
  if (width <= 0) return 0;
  const searchW = searchEl ? (searchEl.offsetWidth || Math.round(searchEl.getBoundingClientRect().width)) : 0;
  return Math.max(1, width - TABS_PAD_X - (searchW > 0 ? searchW + TAB_GAP : 0));
}

function TabButton({ label, active, focusable, className, testId, buttonRef, onClick, onKeyDown }: TabButtonProps) {
  return (
    <button ref={buttonRef} type="button" role="tab" data-testid={testId} aria-selected={active} tabIndex={focusable ? 0 : -1} className={className} style={{ whiteSpace: 'nowrap', flexShrink: 0 }} onClick={onClick} onKeyDown={onKeyDown}>
      {label}
    </button>
  );
}

function QuickSearch({
  searchQuery, searchLlm, onSearchQueryChange, onSearchLlmChange, onOpenSearch, searchInputRef, wrapRef,
}: Required<Pick<TabsProps, 'searchQuery' | 'searchLlm' | 'onSearchQueryChange'>> & Pick<TabsProps, 'onSearchLlmChange' | 'onOpenSearch' | 'searchInputRef'> & { wrapRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={wrapRef} className="tabs-search">
      <input ref={searchInputRef} type="search" className="tabs-search-input" data-testid="topbar-search-input" aria-label="Поиск по сообщениям" placeholder="Поиск ⌘K…" value={searchQuery} onChange={(e) => onSearchQueryChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onOpenSearch?.(); }} />
      {onSearchLlmChange && (
        <label className="field-inline" title="Поиск с LLM-ассистентом">
          <input type="checkbox" data-testid="topbar-search-llm" checked={searchLlm} onChange={(e) => onSearchLlmChange(e.target.checked)} />LLM
        </label>
      )}
      <button type="button" data-testid="topbar-search-submit" onClick={() => onOpenSearch?.()}>Найти</button>
    </div>
  );
}

/** Triage navigation tabs with responsive «Ещё ▾» overflow, roving aria-selected/tabIndex, and inline quick search. */
export function NavTabs({
  value, navMode = 'inbox', onChange, onToggleChannels,
  searchQuery = '', searchLlm = false, onSearchQueryChange, onSearchLlmChange, onOpenSearch, searchInputRef,
}: TabsProps) {
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tabWidthsRef = useRef<Record<string, number>>({});
  const [availableWidth, setAvailableWidth] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const channelsActive = Boolean(onToggleChannels) && navMode === 'channels';

  const allItems = useMemo<NavItem[]>(() => [
    ...TABS.map((t) => ({ key: t.key, label: t.label, isChannels: false, active: navMode === 'inbox' && value === t.key, onSelect: () => onChange(t.key) })),
    ...(onToggleChannels ? [{ key: 'channels', label: 'Каналы', isChannels: true, active: channelsActive, testId: 'toggle-channels-btn', onSelect: onToggleChannels }] : []),
  ], [value, navMode, channelsActive, onChange, onToggleChannels]);

  useLayoutEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const measure = (observed?: number) => {
      const next = readAvailableWidth(el, searchWrapRef.current, observed);
      setAvailableWidth((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => measure(entries[0]?.contentRect?.width)) : null;
    ro?.observe(el);
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => { ro?.disconnect(); window.removeEventListener('resize', onResize); };
  }, [Boolean(onSearchQueryChange)]);

  const { visible, overflow } = useMemo(() => partitionTabs(allItems, availableWidth, tabWidthsRef.current), [allItems, availableWidth]);
  tabRefs.current.length = visible.length;
  useEffect(() => { if (overflow.length === 0 && moreOpen) setMoreOpen(false); }, [overflow.length, moreOpen]);

  const hasSelected = visible.some((item) => item.active);
  const overflowMenuItems = useMemo<MenuActionItem[]>(() => overflow.map((item) => ({
    id: `tab-${item.key}`, label: item.label, selected: item.active,
    testId: item.testId ? `${item.testId}-overflow` : `nav-tab-overflow-${item.key}`, onSelect: item.onSelect,
  })), [overflow]);
  const onKey = (index: number, e: KeyboardEvent<HTMLButtonElement>) => {
    const nextIdx = nextTabIndex(e.key, index, visible.length);
    if (nextIdx === null) return;
    e.preventDefault();
    const next = visible[nextIdx];
    if (next && (!next.isChannels || !channelsActive)) next.onSelect();
    tabRefs.current[nextIdx]?.focus();
  };

  return (
    <div ref={tabsRef} className="tabs" role="tablist" aria-label="Вкладки триажа" style={{ flexWrap: 'nowrap' }}>
      {visible.map((tab, index) => (
        <Fragment key={tab.key}>
          {tab.isChannels && index > 0 && <span className="tabs-divider" aria-hidden="true" />}
          <TabButton label={tab.label} active={tab.active} focusable={tab.active || (!hasSelected && index === 0)} testId={tab.testId} className={tab.isChannels ? (tab.active ? 'tab tab-active tab-channels' : 'tab tab-channels') : (tab.active ? 'tab tab-active' : 'tab')} buttonRef={(el) => { tabRefs.current[index] = el; if (el) { const w = el.offsetWidth || Math.round(el.getBoundingClientRect().width); if (w > 0) tabWidthsRef.current[tab.key] = w; } }} onClick={tab.onSelect} onKeyDown={(e) => onKey(index, e)} />
        </Fragment>
      ))}
      {overflow.length > 0 && (
        <>
          <button ref={moreBtnRef} type="button" className="tab tab-overflow" data-testid="nav-tabs-more" aria-label="Ещё вкладки" aria-haspopup="menu" aria-expanded={moreOpen} style={{ whiteSpace: 'nowrap', flexShrink: 0 }} onClick={() => setMoreOpen((o) => !o)} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setMoreOpen(true); } }}>Ещё ▾</button>
          <MenuSurface open={moreOpen} items={overflowMenuItems} label="Ещё вкладки" triggerRef={moreBtnRef} placement="bottom-end" testId="nav-tabs-overflow-menu" onClose={() => setMoreOpen(false)} />
        </>
      )}
      {onSearchQueryChange && <QuickSearch wrapRef={searchWrapRef} searchQuery={searchQuery} searchLlm={searchLlm} onSearchQueryChange={onSearchQueryChange} onSearchLlmChange={onSearchLlmChange} onOpenSearch={onOpenSearch} searchInputRef={searchInputRef} />}
    </div>
  );
}

export { NavTabs as Tabs };
export default NavTabs;
