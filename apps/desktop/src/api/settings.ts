import { apiFetch } from './client';
import uiPresets from '../../../../packages/mostiq-core/src/ui-presets.json';
import type {
  ChannelNotificationSetting,
  LlmSettings,
  LlmSettingsUpdate,
  MuteRule,
  MuteScope,
  NotificationSettings,
  ReplayResult,
  UiSettings,
  UiSettingsV2Response,
  WorkspaceSettings,
  WorkspaceSettingsResult,
} from './types';

const enc = encodeURIComponent;

function list<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const record = (payload ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as T[];
  }
  return [];
}

function unwrap<T>(payload: unknown, key: string): T {
  const record = (payload ?? {}) as Record<string, unknown>;
  return record[key] && typeof record[key] === 'object'
    ? record[key] as T
    : payload as T;
}

async function fetchSettingsRecord<T>(path: string): Promise<T> {
  return unwrap<T>(await apiFetch<unknown>(path), 'settings');
}

async function patchSettingsRecord<T, P = Partial<T>>(path: string, patch: P): Promise<T> {
  return unwrap<T>(await apiFetch<unknown>(path, { method: 'PATCH', body: patch }), 'settings');
}

export async function fetchNotificationSettings(): Promise<NotificationSettings> {
  return fetchSettingsRecord<NotificationSettings>('/settings/notifications');
}

export async function updateNotificationSettings(
  patch: Partial<NotificationSettings>,
): Promise<NotificationSettings> {
  return patchSettingsRecord<NotificationSettings>('/settings/notifications', patch);
}

export async function updateChannelNotifications(
  channelId: string,
  patch: Partial<ChannelNotificationSetting>,
): Promise<ChannelNotificationSetting> {
  const raw = await apiFetch<unknown>(`/channels/${enc(channelId)}/notifications`, {
    method: 'PATCH',
    body: patch,
  });
  return unwrap<ChannelNotificationSetting>(raw, 'channel');
}

export async function detectAlertChannels(
  payload: Record<string, unknown> = {},
): Promise<ChannelNotificationSetting[]> {
  const raw = await apiFetch<unknown>('/channels/detect-alerts', { method: 'POST', body: payload });
  return list<ChannelNotificationSetting>(raw, ['channels', 'items', 'results']);
}

function unwrapLlmSettings(payload: unknown): LlmSettings {
  const root = (payload ?? {}) as Record<string, unknown>;
  const nested = root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)
    ? root.settings as Record<string, unknown>
    : root;
  const hasToken = typeof root.has_token === 'boolean' ? root.has_token : Boolean(nested.has_token);
  const tokenSource = (root.token_source ?? nested.token_source) as LlmSettings['token_source'];
  const llmAvailable = typeof root.llm_available === 'boolean'
    ? root.llm_available
    : (typeof nested.llm_available === 'boolean' ? nested.llm_available : undefined);
  const llmStatusReason = root.llm_status_reason !== undefined
    ? (root.llm_status_reason as string | null)
    : (nested.llm_status_reason as string | null | undefined);
  const llmCheckedAt = root.llm_checked_at !== undefined
    ? (root.llm_checked_at as number | null)
    : (nested.llm_checked_at as number | null | undefined);
  return {
    ...(nested as unknown as LlmSettings),
    has_token: hasToken,
    keychain_key: typeof (root.keychain_key ?? nested.keychain_key) === 'string' ? String(root.keychain_key ?? nested.keychain_key) : null,
    keychain_supported: typeof (root.keychain_supported ?? nested.keychain_supported) === 'boolean' ? Boolean(root.keychain_supported ?? nested.keychain_supported) : undefined,
    ...(tokenSource !== undefined ? { token_source: tokenSource } : {}),
    ...(llmAvailable !== undefined ? { llm_available: llmAvailable } : {}),
    ...(llmStatusReason !== undefined ? { llm_status_reason: llmStatusReason } : {}),
    ...(llmCheckedAt !== undefined ? { llm_checked_at: llmCheckedAt } : {}),
  };
}

export async function fetchLlmSettings(): Promise<LlmSettings> {
  return unwrapLlmSettings(await apiFetch<unknown>('/settings/llm'));
}

export async function updateLlmSettings(patch: LlmSettingsUpdate): Promise<LlmSettings> {
  return unwrapLlmSettings(await apiFetch<unknown>('/settings/llm', { method: 'PATCH', body: patch }));
}

export { fetchLlmModels } from './mmRealtime';

export async function fetchUiSettings(): Promise<UiSettings> {
  return fetchSettingsRecord<UiSettings>('/settings/ui');
}

export async function updateUiSettings(patch: Partial<UiSettings>): Promise<UiSettings> {
  return patchSettingsRecord<UiSettings>('/settings/ui', patch);
}

type V2Settings = UiSettingsV2Response['settings'];
export interface UiSettingsV2Result {
  settings: V2Settings;
  capabilities?: UiSettingsV2Response['capabilities'];
  rev?: number;
  degraded_legacy_core: boolean;
}
export type UiSettingsV2Patch = { theme?: string; appearance?: Partial<V2Settings['appearance']> };

// Legacy fallback is read-only: it normalizes the response and never writes to core.
function normalizeUiSettingsV2(payload: unknown): UiSettingsV2Result {
  const root = (payload ?? {}) as Record<string, unknown>;
  const nested = root.settings && typeof root.settings === 'object' && !Array.isArray(root.settings)
    ? root.settings as Record<string, unknown>
    : root;
  if (nested.schema_version === 2 && nested.appearance && typeof nested.appearance === 'object'
    && !Array.isArray(nested.appearance)) {
    return {
      settings: nested as unknown as V2Settings,
      capabilities: root.capabilities as UiSettingsV2Response['capabilities'] | undefined,
      rev: typeof root.rev === 'number' ? root.rev : undefined,
      degraded_legacy_core: false,
    };
  }
  const legacy = typeof nested.theme === 'string' ? nested.theme : '';
  const aliases = uiPresets.legacyAliasMap as Record<string, string>;
  const theme = uiPresets.presets.some((preset) => preset.id === legacy)
    ? legacy
    : aliases[legacy] ?? uiPresets.defaultPresetId;
  const preset = uiPresets.presets.find((item) => item.id === theme)
    ?? uiPresets.presets[0];
  return {
    settings: {
      schema_version: 2,
      theme,
      appearance: { ...preset.bundle, overrides: {} } as V2Settings['appearance'],
    },
    capabilities: root.capabilities as UiSettingsV2Response['capabilities'] | undefined,
    rev: typeof root.rev === 'number' ? root.rev : undefined,
    degraded_legacy_core: true,
  };
}

export async function fetchUiSettingsV2(): Promise<UiSettingsV2Result> {
  return normalizeUiSettingsV2(await apiFetch<unknown>('/settings/ui?schema=2'));
}

export async function updateUiSettingsV2(patch: UiSettingsV2Patch): Promise<UiSettingsV2Result> {
  const raw = await apiFetch<unknown>('/settings/ui', {
    method: 'PATCH',
    body: { schema_version: 2, ...patch },
  });
  return normalizeUiSettingsV2(raw);
}

export function testLlmSettings(payload: LlmSettingsUpdate = {}): Promise<Record<string, unknown>> {
  return apiFetch('/settings/llm/test', { method: 'POST', body: payload });
}

export async function listMuteRules(): Promise<{ rules: MuteRule[] }> {
  return { rules: list<MuteRule>(await apiFetch<unknown>('/mute-rules'), ['rules', 'items']) };
}

export function createMuteRule(rule: Omit<MuteRule, 'id'>): Promise<{ rule: MuteRule; audit_id: string }> {
  return apiFetch('/mute-rules', { method: 'POST', body: rule });
}

export function undoMuteAudit(auditId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/mute-rules/undo/${enc(auditId)}`, { method: 'POST', body: {} });
}

export async function replayMuteRules(
  payload: { scope?: MuteScope; target?: string } = {},
): Promise<ReplayResult> {
  const raw = await apiFetch<ReplayResult>('/mute-rules/replay', {
    method: 'POST',
    body: { dry_run: true, ...payload },
  });
  return {
    dry_run: true,
    affected: Number(raw?.affected ?? 0),
    muted: Number(raw?.muted ?? 0),
    restored: Number(raw?.restored ?? 0),
    samples: Array.isArray(raw?.samples) ? raw.samples : [],
  };
}

const DEFAULT_WORKSPACE: WorkspaceSettings = {
  left_width: 260,
  right_width: 340,
  right_panel_open: true,
  active_right_tab: 'passport',
};

function normalizeWorkspace(payload: unknown, degraded = false): WorkspaceSettingsResult {
  const root = (payload ?? {}) as Record<string, unknown>;
  const s = ((root.settings && typeof root.settings === 'object' ? root.settings : root) ?? {}) as Record<string, unknown>;
  return {
    settings: {
      left_width: Number(s.left_width ?? DEFAULT_WORKSPACE.left_width),
      right_width: Number(s.right_width ?? DEFAULT_WORKSPACE.right_width),
      right_panel_open: s.right_panel_open === undefined ? true : Boolean(s.right_panel_open),
      active_right_tab: (s.active_right_tab === 'chat' || s.active_right_tab === 'settings') ? 'chat' : 'passport',
    },
    rev: Number(root.rev ?? 0),
    degraded_legacy_core: degraded,
  };
}

export async function fetchWorkspaceSettings(): Promise<WorkspaceSettingsResult> {
  try {
    return normalizeWorkspace(await apiFetch<unknown>('/settings/ui/workspace'));
  } catch (err) {
    if (String(err).includes('404')) return normalizeWorkspace({}, true);
    throw err;
  }
}

export async function patchWorkspaceSettings(
  patch: Partial<WorkspaceSettings> & { expected_rev?: number; viewport_width?: number },
): Promise<WorkspaceSettingsResult> {
  // Ядро хранит прежний ключ вкладки; в UI это теперь чат.
  const body = patch.active_right_tab === 'chat' ? { ...patch, active_right_tab: 'settings' } : patch;
  return normalizeWorkspace(await apiFetch<unknown>('/settings/ui/workspace', { method: 'PATCH', body }));
}
