import { useState } from 'react';
import type { ChannelSummary, ChatScopeKind, ExtendedPassport, MentionInteraction } from '../api';
import { useLlmAvailability } from '../hooks/useLlmAvailability';
import type { UseUiSettingsResult } from '../hooks/useUiSettings';
import type { UiTheme, UiThemeInput } from '../theme';
import PassportPanel from './PassportPanel';
import { type ChannelSettings } from './SettingsPanel';
import ThreadChatPanel from './ThreadChatPanel';

export type SidePanelTab = 'passport' | 'chat';

export interface SidePanelProps {
  /** @deprecated UX-v20: вкладок нет (паспорт и чат всегда вместе); проп оставлен для совместимости с App. */
  activeTab?: SidePanelTab;
  /** @deprecated UX-v20: вкладок нет; проп оставлен для совместимости с App. */
  onTabChange?: (tab: SidePanelTab) => void;
  passport: ExtendedPassport | null;
  enriching: boolean;
  onSavePassport: (patch: Record<string, unknown>) => void;
  onEnrichPassport: () => void;
  onNotice?: (message: string) => void;
  onOpenThread?: (threadId: string) => void;
  threadId: string | null;
  selectedChannel?: ChannelSummary | null;
  navMode?: string;
  mmUrl?: string;
  onChannelUpdated?: (settings: ChannelSettings) => void;
  theme: UiThemeInput;
  themeStatusText?: string | null;
  onThemeChange: (next: UiTheme) => void;
  uiSettings?: UseUiSettingsResult;
  coreReady?: boolean;
  llmAvailable?: boolean;
  llmStatusReason?: string | null;
  mentionContext?: MentionInteraction;
  /** @deprecated UX-v20: теги убраны из компактной сути; проп оставлен для совместимости с App. */
  onTagClick?: (tag: string) => void;
}

function resolveChatScope(
  selectedChannel: ChannelSummary | null | undefined,
  threadId: string | null,
  passport: ExtendedPassport | null,
  navMode?: string,
): { scopeKind: ChatScopeKind; scopeId: string; channelId: string | null; scopeLabel: string } {
  const activeChannel = !navMode || navMode === 'channels' ? selectedChannel : null;
  if (activeChannel) {
    const scopeKind: ChatScopeKind = activeChannel.type === 'D' || activeChannel.type === 'G' ? 'dm' : 'channel';
    return {
      scopeKind,
      scopeId: activeChannel.id,
      channelId: activeChannel.id,
      scopeLabel: activeChannel.display_name || activeChannel.name || activeChannel.id,
    };
  }
  const activeThreadId = navMode === 'feed' || navMode === 'search' ? null : threadId;
  if (activeThreadId) {
    const scopeKind: ChatScopeKind = passport?.is_dm && passport?.channel_id ? 'dm' : 'thread';
    const scopeLabel = passport?.is_dm
      ? (passport.resolved_display_name || passport.title || passport.channel_name || activeThreadId)
      : (passport?.title || passport?.resolved_display_name || passport?.channel_name || activeThreadId);
    return {
      scopeKind,
      scopeId: scopeKind === 'dm' ? (passport?.channel_id ?? activeThreadId) : activeThreadId,
      channelId: passport?.channel_id ?? null,
      scopeLabel,
    };
  }
  return { scopeKind: 'global', scopeId: 'workspace', channelId: null, scopeLabel: 'Все пространство' };
}

export default function SidePanel(props: SidePanelProps) {
  const { passport, threadId, selectedChannel, navMode, coreReady, llmAvailable, llmStatusReason } = props;
  const [passportCollapsed, setPassportCollapsed] = useState(false);
  const fallbackLlm = useLlmAvailability({
    coreReady: llmAvailable === undefined ? (coreReady ?? true) : false,
  });
  const resolvedLlmAvailable = llmAvailable ?? fallbackLlm.llmAvailable;
  const resolvedLlmReason = llmAvailable !== undefined
    ? (llmStatusReason ?? null)
    : (llmStatusReason !== undefined ? llmStatusReason : fallbackLlm.llmStatusReason);
  const { scopeKind, scopeId, channelId: resolvedChannelId, scopeLabel } = resolveChatScope(
    selectedChannel, threadId, passport, navMode,
  );

  return (
    <aside id="right-pane" className="side-panel" data-testid="side-panel" data-llm-available={resolvedLlmAvailable} aria-label="Боковая панель">
      {(passport || threadId) && (
        <div className="side-panel-passport" data-testid="side-panel-passport" data-collapsed={passportCollapsed || undefined}>
          <PassportPanel
            passport={passport}
            busy={props.enriching}
            llmAvailable={resolvedLlmAvailable}
            llmStatusReason={resolvedLlmReason}
            mentionContext={props.mentionContext}
            onSave={props.onSavePassport}
            onEnrich={props.onEnrichPassport}
            onNotice={props.onNotice}
            collapsed={passportCollapsed}
            onToggleCollapsed={() => setPassportCollapsed((v) => !v)}
          />
        </div>
      )}
      <div className="side-panel-chat" data-testid="side-panel-chat">
        <ThreadChatPanel defaultOpen
          scopeKind={scopeKind}
          scopeId={scopeId}
          channelId={resolvedChannelId}
          scopeLabel={scopeLabel}
          llmAvailable={resolvedLlmAvailable}
          llmStatusReason={resolvedLlmReason}
          onSelectThread={props.onOpenThread}
          onNotice={props.onNotice}
        />
      </div>
    </aside>
  );
}
