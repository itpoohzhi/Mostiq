import { apiFetch } from './client';
import type {
  ChannelNotificationSetting,
  LlmSettings,
  LlmSettingsUpdate,
  MuteRule,
  MuteScope,
  NotificationSettings,
  ReplayResult,
  UiSettings,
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
