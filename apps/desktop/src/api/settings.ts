import { apiFetch } from './client';
import type {
  ChannelNotificationSetting,
  LlmSettings,
  LlmSettingsUpdate,
  MuteRule,
  MuteScope,
  NotificationSettings,
  ReplayResult,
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

export async function fetchNotificationSettings(): Promise<NotificationSettings> {
  const raw = await apiFetch<unknown>('/settings/notifications');
  return unwrap<NotificationSettings>(raw, 'settings');
}

export async function updateNotificationSettings(
  patch: Partial<NotificationSettings>,
): Promise<NotificationSettings> {
  const raw = await apiFetch<unknown>('/settings/notifications', {
    method: 'PATCH',
    body: patch,
  });
  return unwrap<NotificationSettings>(raw, 'settings');
}

export async function updateChannelNotifications(
  channelId: string,
  patch: Partial<ChannelNotificationSetting>,
): Promise<ChannelNotificationSetting> {
  const raw = await apiFetch<unknown>(
    `/settings/notifications/channels/${enc(channelId)}`,
    { method: 'PATCH', body: patch },
  );
  return unwrap<ChannelNotificationSetting>(raw, 'channel');
}

export async function detectAlertChannels(
  payload: Record<string, unknown> = {},
): Promise<ChannelNotificationSetting[]> {
  const raw = await apiFetch<unknown>('/settings/notifications/detect', {
    method: 'POST',
    body: payload,
  });
  return list<ChannelNotificationSetting>(raw, ['channels', 'items', 'results']);
}

export async function fetchLlmSettings(): Promise<LlmSettings> {
  const raw = await apiFetch<unknown>('/settings/llm');
  return unwrap<LlmSettings>(raw, 'settings');
}

export async function updateLlmSettings(
  patch: LlmSettingsUpdate,
): Promise<LlmSettings> {
  const raw = await apiFetch<unknown>('/settings/llm', {
    method: 'PATCH',
    body: patch,
  });
  return unwrap<LlmSettings>(raw, 'settings');
}

export function testLlmSettings(
  payload: LlmSettingsUpdate = {},
): Promise<Record<string, unknown>> {
  return apiFetch('/settings/llm/test', { method: 'POST', body: payload });
}

export async function listMuteRules(): Promise<{ rules: MuteRule[] }> {
  const raw = await apiFetch<unknown>('/mute-rules');
  return { rules: list<MuteRule>(raw, ['rules', 'items']) };
}

export function createMuteRule(
  rule: Omit<MuteRule, 'id'>,
): Promise<{ rule: MuteRule; audit_id: string }> {
  return apiFetch('/mute-rules', { method: 'POST', body: rule });
}

export function undoMuteAudit(auditId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/mute-rules/undo/${enc(auditId)}`, {
    method: 'POST',
    body: {},
  });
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
