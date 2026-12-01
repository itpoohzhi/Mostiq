import type { ExtendedPassport } from '../api';
import type { UseUiSettingsResult } from '../hooks/useUiSettings';
import type { UiTheme, UiThemeInput } from '../theme';
import PassportPanel from './PassportPanel';
import SettingsPanel, { type ChannelSettings } from './SettingsPanel';

export type SidePanelTab = 'passport' | 'settings';

interface Props {
  activeTab: SidePanelTab;
  onTabChange: (tab: SidePanelTab) => void;
  passport: ExtendedPassport | null;
  enriching: boolean;
  onSavePassport: (patch: Record<string, unknown>) => void;
  onEnrichPassport: () => void;
  onNotice?: (message: string) => void;
  threadId: string | null;
  onChannelUpdated?: (settings: ChannelSettings) => void;
  theme: UiThemeInput;
  themeStatusText?: string | null;
  onThemeChange: (next: UiTheme) => void;
  uiSettings?: UseUiSettingsResult;
}

const SIDE_TABS: { key: SidePanelTab; label: string }[] = [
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
            data-testid={`side-tab-${item.key}`}
            aria-selected={activeTab === item.key}
            onClick={() => onTabChange(item.key)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="side-panel-body">
        {activeTab === 'passport' && (
          <PassportPanel
            passport={passport}
            busy={props.enriching}
            onSave={props.onSavePassport}
            onEnrich={props.onEnrichPassport}
            onNotice={props.onNotice}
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
