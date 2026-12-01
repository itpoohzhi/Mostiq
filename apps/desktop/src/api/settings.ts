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

export async function fetchLlmSettings(): Promise<LlmSettings> {
  return fetchSettingsRecord<LlmSettings>('/settings/llm');
}

export async function updateLlmSettings(patch: LlmSettingsUpdate): Promise<LlmSettings> {
  return patchSettingsRecord<LlmSettings, LlmSettingsUpdate>('/settings/llm', patch);
}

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
