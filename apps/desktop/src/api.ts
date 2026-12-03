export * from './api/types';
export * from './api/client';
export * from './api/threads';
export * from './api/search';
export * from './api/settings';
export * from './api/users';

import { apiFetch, getCoreConfig } from './api/client';
import {
  enrichThreadPassport,
  explainThread,
  fetchChannelThreads,
  fetchChannels,
  fetchInbox,
  fetchPassport,
  fetchThread,
  setTriage,
  updatePassport,
} from './api/threads';
import { resolvePostContext } from './api/channelFeed';
import {
  clearSearchVisited,
  fetchSearchVisited,
  markSearchVisited,
  searchMessages,
} from './api/search';
import {
  createMuteRule,
  detectAlertChannels,
  fetchLlmSettings,
  fetchNotificationSettings,
  fetchUiSettings,
  fetchUiSettingsV2,
  listMuteRules,
  replayMuteRules,
  testLlmSettings,
  undoMuteAudit,
  updateChannelNotifications,
  updateLlmSettings,
  updateNotificationSettings,
  updateUiSettings,
  updateUiSettingsV2,
} from './api/settings';
import { fetchUsersDirectory, resolveMentionUsers } from './api/users';
import type {
  MuteRule,
  NotificationItem,
  Passport,
  ThreadDetail,
  ThreadPassport,
  UiSettings,
  UiTheme,
} from './api/types';

export const api = {
  health: () => apiFetch<{ ok: boolean }>('/health'),
  status: getCoreConfig,
  inbox: fetchInbox,
  users: fetchUsersDirectory,
  resolveUsers: resolveMentionUsers,
  channels: fetchChannels,
  channelThreads: fetchChannelThreads,
  resolvePostContext,
  thread: fetchThread,
  search: searchMessages,
  passport: fetchPassport,
  savePassport: updatePassport,
  enrich: enrichThreadPassport,
  triage: setTriage,
  explain: explainThread,
  searchVisited: fetchSearchVisited,
  markSearchVisited,
  clearSearchVisited,
  muteRules: listMuteRules,
  createMuteRule,
  undo: undoMuteAudit,
  replay: replayMuteRules,
  getLlmSettings: fetchLlmSettings,
  saveLlmSettings: updateLlmSettings,
  updateLlmSettings,
  testLlmSettings,
  getUiSettings: fetchUiSettings,
  saveUiSettings: updateUiSettings,
  updateUiSettings,
  uiSettingsV2: fetchUiSettingsV2,
  saveUiSettingsV2: updateUiSettingsV2,
  getNotificationPolicy: fetchNotificationSettings,
  saveNotificationPolicy: updateNotificationSettings,
  updateChannelNotifications,
  saveChannelSettings: updateChannelNotifications,
  detectAlertChannels,
  notifications: async () => {
    const raw = await apiFetch<unknown>('/notifications');
    const record = (raw ?? {}) as Record<string, unknown>;
    const notifications = Array.isArray(raw)
      ? raw as NotificationItem[]
      : Array.isArray(record.notifications)
        ? record.notifications as NotificationItem[]
        : Array.isArray(record.items)
          ? record.items as NotificationItem[]
          : [];
    return { notifications };
  },
  notificationAction: (id: string, action: string) =>
    apiFetch<{ ok: boolean }>(`/notifications/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: { action },
    }),
};

export type { Passport, ThreadDetail, ThreadPassport, MuteRule, UiTheme, UiSettings };
