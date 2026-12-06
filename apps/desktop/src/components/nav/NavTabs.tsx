// AD-002 (REQ-02, REQ-07): «Каналы» — элемент №0, TABS (включая «Треды»), затем «Поиск».
// Чистая модель (порядок, ширины, partition, roving tabindex) вынесена в navTabsModel.ts.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { TabKey } from '../../api';
import type { NavMode } from '../../hooks/useThreadSession';
import { MenuSurface, type MenuActionItem } from '../menu/MenuSurface';
import { TABS_PAD_X, buildNavItems, nextTabIndex, partitionTabs, type NavItem } from './navTabsModel';
import { ThreadFilterTabs, type ThreadFilterTabsProps } from './ThreadFilterTabs';

export interface TabsProps {
  value: TabKey;
  navMode?: NavMode;
  onChange: (tab: TabKey) => void;
  onToggleChannels?: () => void;
  onOpenSearch?: () => void;
  onOpenFeed?: () => void;
  todoCount?: number;
  threadFilters?: ThreadFilterTabsProps;
}

interface TabButtonProps {
  label: string;
  badge?: number;
  tabKey: string;
  active: boolean;
  focusable: boolean;
  className: string;
  testId?: string;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

function TabButton({ label, badge, tabKey, active, focusable, className, testId, buttonRef, onClick, onKeyDown }: TabButtonProps) {
  return (
    <button ref={buttonRef} type="button" role="tab" data-testid={testId} aria-selected={active} tabIndex={focusable ? 0 : -1} className={className} style={{ whiteSpace: 'nowrap', flexShrink: 0 }} onClick={onClick} onKeyDown={onKeyDown}>
      {label}
      {badge != null && badge > 0 && <span className="tab-badge" data-testid={`nav-tab-${tabKey}-badge`}>{badge}</span>}
    </button>
  );
}

/** Triage navigation tabs: Каналы №0, «Треды» в TABS, Поиск и адаптивное меню «Ещё ▾». */
export function NavTabs({ value, navMode = 'inbox', onChange, onToggleChannels, onOpenSearch, onOpenFeed, todoCount, threadFilters }: TabsProps) {
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tabWidthsRef = useRef<Record<string, number>>({});
  const [availableWidth, setAvailableWidth] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);

  const channelsActive = Boolean(onToggleChannels) && navMode === 'channels';
  const allItems = useMemo<NavItem[]>(
    () => buildNavItems({ value, navMode, onChange, onToggleChannels, onOpenSearch, onOpenFeed, todoCount }),
    [value, navMode, onChange, onToggleChannels, onOpenSearch, onOpenFeed, todoCount],
  );

  useLayoutEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    let rafId = 0;
    const measure = (observed?: number) => {
      const width = observed && observed > 0 ? observed : (el.clientWidth || Math.round(el.getBoundingClientRect().width));
      const next = width > 0 ? Math.max(1, width - TABS_PAD_X) : 0;
      setAvailableWidth((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect?.width;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => measure(w));
    }) : null;
    ro?.observe(el);
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => { cancelAnimationFrame(rafId); ro?.disconnect(); window.removeEventListener('resize', onResize); };
  }, []);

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
    <>
    <div ref={tabsRef} className="tabs" role="tablist" aria-label="Вкладки триажа" style={{ flexWrap: 'nowrap' }}>
      {visible.map((tab, index) => (
        <Fragment key={tab.key}>
          {tab.isDividerBefore && index > 0 && <span className="tabs-divider" aria-hidden="true" />}
          <TabButton
            label={tab.label} badge={tab.badge} tabKey={tab.key} active={tab.active} focusable={tab.active || (!hasSelected && index === 0)} testId={tab.testId}
            className={tab.isChannels ? (tab.active ? 'tab tab-active tab-channels' : 'tab tab-channels') : (tab.active ? 'tab tab-active' : 'tab')}
            buttonRef={(el) => { tabRefs.current[index] = el; if (el) { const w = el.offsetWidth || Math.round(el.getBoundingClientRect().width); if (w > 0) tabWidthsRef.current[tab.key] = w; } }}
            onClick={tab.onSelect} onKeyDown={(e) => onKey(index, e)}
          />
        </Fragment>
      ))}
      {overflow.length > 0 && (
        <>
          <button ref={moreBtnRef} type="button" className="tab tab-overflow" data-testid="nav-tabs-more" aria-label="Ещё вкладки" aria-haspopup="menu" aria-expanded={moreOpen} style={{ whiteSpace: 'nowrap', flexShrink: 0 }} onClick={() => setMoreOpen((o) => !o)} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setMoreOpen(true); } }}>Ещё ▾</button>
          <MenuSurface open={moreOpen} items={overflowMenuItems} label="Ещё вкладки" triggerRef={moreBtnRef} placement="bottom-end" testId="nav-tabs-overflow-menu" onClose={() => setMoreOpen(false)} />
        </>
      )}
    </div>
    {navMode === 'inbox' && value === 'threads' && threadFilters && <ThreadFilterTabs {...threadFilters} />}
    </>
  );
}

export { NavTabs as Tabs };
export default NavTabs;
