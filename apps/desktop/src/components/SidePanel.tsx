import type { ExtendedPassport, MentionInteraction } from '../api';
import { useLlmAvailability } from '../hooks/useLlmAvailability';
import type { UseUiSettingsResult } from '../hooks/useUiSettings';
import type { UiTheme, UiThemeInput } from '../theme';
import PassportPanel from './PassportPanel';
import SettingsPanel, { type ChannelSettings } from './SettingsPanel';
import ThreadChatPanel from './ThreadChatPanel';

export type SidePanelTab = 'passport' | 'settings';

export interface SidePanelProps {
  activeTab: SidePanelTab;
  onTabChange: (tab: SidePanelTab) => void;
  passport: ExtendedPassport | null;
  enriching: boolean;
  onSavePassport: (patch: Record<string, unknown>) => void;
  onEnrichPassport: () => void;
  onNotice?: (message: string) => void;
  onOpenThread?: (threadId: string) => void;
  threadId: string | null;
  onChannelUpdated?: (settings: ChannelSettings) => void;
  theme: UiThemeInput;
  themeStatusText?: string | null;
  onThemeChange: (next: UiTheme) => void;
  uiSettings?: UseUiSettingsResult;
  coreReady?: boolean;
  llmAvailable?: boolean;
  llmStatusReason?: string | null;
  mentionContext?: MentionInteraction;
  onTagClick?: (tag: string) => void;
}

const SIDE_TABS: { key: SidePanelTab; label: string }[] = [
  { key: 'passport', label: 'Паспорт' },
  { key: 'settings', label: 'Настройки' },
];

export default function SidePanel(props: SidePanelProps) {
  const { activeTab, onTabChange, passport, threadId, coreReady, llmAvailable, llmStatusReason } = props;
  const fallbackLlm = useLlmAvailability({
    coreReady: llmAvailable === undefined ? (coreReady ?? true) : false,
  });
  const resolvedLlmAvailable = llmAvailable ?? fallbackLlm.llmAvailable;
  const resolvedLlmReason = llmAvailable !== undefined
    ? (llmStatusReason ?? null)
    : (llmStatusReason !== undefined ? llmStatusReason : fallbackLlm.llmStatusReason);
  const scopeKind = passport?.is_dm && passport?.channel_id ? 'dm' : 'thread';
  const scopeId = scopeKind === 'dm' ? (passport?.channel_id ?? threadId) : threadId;

  return (
    <aside id="right-pane" className="side-panel" data-testid="side-panel" data-llm-available={resolvedLlmAvailable} aria-label="Боковая панель">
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
          <>
            <PassportPanel
              passport={passport}
              busy={props.enriching}
              llmAvailable={resolvedLlmAvailable}
              llmStatusReason={resolvedLlmReason}
              mentionContext={props.mentionContext}
              onSave={props.onSavePassport}
              onEnrich={props.onEnrichPassport}
              onNotice={props.onNotice}
              onTagClick={props.onTagClick}
            />
            <ThreadChatPanel
              scopeKind={scopeKind}
              scopeId={scopeId}
              channelId={passport?.channel_id ?? null}
              llmAvailable={resolvedLlmAvailable}
              llmStatusReason={resolvedLlmReason}
              onSelectThread={props.onOpenThread}
              onNotice={props.onNotice}
            />
          </>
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
