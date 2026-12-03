import type { ChannelCategory, ChannelSummary, ThreadSummary } from '../../api';
import type { WorkspaceTeamSummary } from '../../lib/activeTeam';

export const TEAMS_FIXTURE: WorkspaceTeamSummary[] = [
  { id: 't-genai', name: 'genai', display_name: 'GenAI', icon_monogram: 'GA', channels_count: 1, unread_count: 4 },
  { id: 't-sberdev', name: 'sberdev', display_name: 'SBER DEVICES', icon_monogram: 'SD', channels_count: 1, unread_count: 2 },
];

export const CHANNELS_FIXTURE: ChannelSummary[] = [
  { id: 'ch-g', team_id: 't-genai', type: 'O', name: 'genai-core', display_name: 'GenAI Core', threads_count: 2, unread_count: 4 },
  { id: 'ch-s', team_id: 't-sberdev', type: 'O', name: 'devops_support', display_name: 'DevOps Support', threads_count: 1, unread_count: 2 },
];

export const CATEGORIES_FIXTURE: ChannelCategory[] = [
  { id: 'cat-fav', team_id: 't-genai', display_name: 'ИЗБРАННОЕ', type: 'favorites', sort_order: 0, collapsed: true, channel_ids: ['ch-g'] },
  { id: 'cat-ops', team_id: 't-sberdev', display_name: 'ОПЕРАЦИИ', type: 'custom', sort_order: 1, collapsed: false, channel_ids: ['ch-s'] },
];

export const THREADS_FIXTURE: ThreadSummary[] = [
  { id: 'th-1', title: 'Инцидент PgBouncer', channel_id: 'ch-g', channel_name: 'GenAI Core', team_id: 't-genai', unread: 3, unread_count: 3, preview: 'OOMKilled в поде', last_post_at: 1733200000000 },
  { id: 'th-2', title: 'Релиз SDK', channel_id: 'ch-s', channel_name: 'DevOps Support', team_id: 't-sberdev', unread: 1, unread_count: 1, preview: 'Готово к выкладке', last_post_at: 1733190000000 },
];
