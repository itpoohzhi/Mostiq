import { useRef, type KeyboardEvent, type RefObject } from 'react';
import { TABS, type TabKey } from '../../api';

export interface TabsProps {
  value: TabKey;
  navMode?: 'inbox' | 'channels';
  onChange: (tab: TabKey) => void;
  onToggleChannels?: () => void;
  searchQuery?: string;
  searchLlm?: boolean;
  onSearchQueryChange?: (value: string) => void;
  onSearchLlmChange?: (value: boolean) => void;
  onOpenSearch?: () => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
}

interface TabButtonProps {
  label: string;
  active: boolean;
  focusable: boolean;
  className: string;
  testId?: string;
  buttonRef: (el: HTMLButtonElement | null) => void;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

function getNextTabIndex(key: string, index: number, total: number): number | null {
  if (key === 'ArrowRight') return (index + 1) % total;
  if (key === 'ArrowLeft') return (index - 1 + total) % total;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return null;
}

function TabButton({ label, active, focusable, className, testId, buttonRef, onClick, onKeyDown }: TabButtonProps) {
  return (
    <button
      ref={buttonRef} type="button" role="tab" data-testid={testId}
      aria-selected={active} tabIndex={focusable ? 0 : -1}
      className={className} onClick={onClick} onKeyDown={onKeyDown}
    >
      {label}
    </button>
  );
}

function QuickSearch({
  searchQuery, searchLlm, onSearchQueryChange, onSearchLlmChange, onOpenSearch, searchInputRef,
}: Required<Pick<TabsProps, 'searchQuery' | 'searchLlm' | 'onSearchQueryChange'>> & Pick<TabsProps, 'onSearchLlmChange' | 'onOpenSearch' | 'searchInputRef'>) {
  return (
    <div className="tabs-search">
      <input
        ref={searchInputRef} type="search" className="tabs-search-input" data-testid="topbar-search-input"
        aria-label="Поиск по сообщениям" placeholder="Поиск ⌘K…" value={searchQuery}
        onChange={(e) => onSearchQueryChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') onOpenSearch?.(); }}
      />
      {onSearchLlmChange && (
        <label className="field-inline" title="Поиск с LLM-ассистентом">
          <input type="checkbox" data-testid="topbar-search-llm" checked={searchLlm} onChange={(e) => onSearchLlmChange(e.target.checked)} />
          LLM
        </label>
      )}
      <button type="button" data-testid="topbar-search-submit" onClick={() => onOpenSearch?.()}>Найти</button>
    </div>
  );
}

function moveRovingTab(
  e: KeyboardEvent<HTMLButtonElement>, index: number, refs: Array<HTMLButtonElement | null>,
  channelsActive: boolean, onChange: (tab: TabKey) => void, onToggleChannels?: () => void,
) {
  const nextIdx = getNextTabIndex(e.key, index, TABS.length + (onToggleChannels ? 1 : 0));
  if (nextIdx === null) return;
  e.preventDefault();
  if (nextIdx < TABS.length) onChange(TABS[nextIdx].key);
  else if (!channelsActive) onToggleChannels?.();
  refs[nextIdx]?.focus();
}

/** Triage navigation tabs with channels toggle, roving aria-selected/tabIndex, and inline quick search. */
export function NavTabs({
  value, navMode = 'inbox', onChange, onToggleChannels,
  searchQuery = '', searchLlm = false, onSearchQueryChange, onSearchLlmChange, onOpenSearch, searchInputRef,
}: TabsProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const channelsActive = Boolean(onToggleChannels) && navMode === 'channels';
  const hasSelected = channelsActive || TABS.some((t) => navMode === 'inbox' && value === t.key);
  const onKey = (idx: number, e: KeyboardEvent<HTMLButtonElement>) => moveRovingTab(e, idx, tabRefs.current, channelsActive, onChange, onToggleChannels);
  return (
    <div className="tabs" role="tablist" aria-label="Вкладки триажа">
      {TABS.map((tab, index) => {
        const active = navMode === 'inbox' && value === tab.key;
        return (
          <TabButton
            key={tab.key} label={tab.label} active={active} focusable={active || (!hasSelected && index === 0)}
            className={active ? 'tab tab-active' : 'tab'} buttonRef={(el) => { tabRefs.current[index] = el; }}
            onClick={() => onChange(tab.key)} onKeyDown={(e) => onKey(index, e)}
          />
        );
      })}
      {onToggleChannels && (
        <>
          <span className="tabs-divider" aria-hidden="true" />
          <TabButton
            label="Каналы" active={channelsActive} focusable={channelsActive} testId="toggle-channels-btn"
            className={channelsActive ? 'tab tab-active tab-channels' : 'tab tab-channels'}
            buttonRef={(el) => { tabRefs.current[TABS.length] = el; }}
            onClick={onToggleChannels} onKeyDown={(e) => onKey(TABS.length, e)}
          />
        </>
      )}
      {onSearchQueryChange && (
        <QuickSearch
          searchQuery={searchQuery} searchLlm={searchLlm} onSearchQueryChange={onSearchQueryChange}
          onSearchLlmChange={onSearchLlmChange} onOpenSearch={onOpenSearch} searchInputRef={searchInputRef}
        />
      )}
    </div>
  );
}

export { NavTabs as Tabs };
export default NavTabs;
