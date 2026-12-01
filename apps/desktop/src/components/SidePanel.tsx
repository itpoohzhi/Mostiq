import SearchWorkspace, { type SearchHitItem } from './SearchWorkspace';
import PassportPanel from './PassportPanel';
import SettingsPanel, { type ChannelSettings } from './SettingsPanel';
import type { ExtendedPassport } from './StickyPassport';
import type { UiTheme, UiThemeInput } from '../theme';
import type { UseUiSettingsResult } from '../hooks/useUiSettings';

export type SidePanelTab = 'search' | 'passport' | 'settings';

interface Props {
  activeTab: SidePanelTab;
  onTabChange: (tab: SidePanelTab) => void;
  searchQuery: string;
  searchLlm: boolean;
  searchHits: SearchHitItem[];
  searchLlmAnswer: string | null;
  visitedIds: Record<string, boolean>;
  searchLoading: boolean;
  searchError: string | null;
  focusSignal: number;
  onSearchQueryChange: (value: string) => void;
  onSearchLlmChange: (value: boolean) => void;
  onSelectHit: (hit: SearchHitItem) => void;
  passport: ExtendedPassport | null;
  enriching: boolean;
  onSavePassport: (patch: Record<string, unknown>) => void;
  onEnrichPassport: () => void;
  threadId: string | null;
  onChannelUpdated?: (settings: ChannelSettings) => void;
  theme: UiThemeInput;
  themeStatusText?: string | null;
  onThemeChange: (next: UiTheme) => void;
  uiSettings?: UseUiSettingsResult;
}

const SIDE_TABS: { key: SidePanelTab; label: string }[] = [
  { key: 'search', label: 'Поиск' },
  { key: 'passport', label: 'Паспорт' },
  { key: 'settings', label: 'Настройки' },
];

export default function SidePanel(props: Props) {
  const { activeTab, onTabChange, passport, threadId } = props;

  return (
    <aside className="side-panel" data-testid="side-panel" aria-label="Боковая панель">
      <div className="side-panel-tabs" role="tablist" aria-label="Вкладки боковой панели">
        {SIDE_TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={activeTab === item.key}
            onClick={() => onTabChange(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="side-panel-body">
        {activeTab === 'search' && (
          <SearchWorkspace
            query={props.searchQuery}
            llmAssist={props.searchLlm}
            hits={props.searchHits}
            llmAnswer={props.searchLlmAnswer}
            visitedIds={props.visitedIds}
            loading={props.searchLoading}
            error={props.searchError}
            focusSignal={props.focusSignal}
            onQueryChange={props.onSearchQueryChange}
            onLlmAssistChange={props.onSearchLlmChange}
            onSelectHit={props.onSelectHit}
          />
        )}
        {activeTab === 'passport' && (
          <PassportPanel
            passport={passport}
            busy={props.enriching}
            onSave={props.onSavePassport}
            onEnrich={props.onEnrichPassport}
          />
        )}
        {activeTab === 'settings' && (
          <SettingsPanel
            threadId={threadId}
            channelId={passport?.channel_id ?? null}
            channelName={passport?.channel_name ?? ''}
            onChannelUpdated={props.onChannelUpdated}
            theme={props.theme}
            themeStatusText={props.themeStatusText}
            onThemeChange={props.onThemeChange}
            uiSettings={props.uiSettings}
          />
        )}
      </div>
    </aside>
  );
}
