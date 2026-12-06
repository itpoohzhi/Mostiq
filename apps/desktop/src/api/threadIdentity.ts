import type { ThreadSummary } from './types';

/** Поля проекции треда одинаковы в обычном inbox и CRT. */
export function normalizeThreadIdentity(value: Record<string, unknown>): Partial<ThreadSummary> {
  const nullable = (key: string) => typeof value[key] === 'string' ? value[key] as string : null;
  return {
    peer_user_id: nullable('peer_user_id'), peer_name: nullable('peer_name'),
    author_id: value.from_webhook ? null : nullable('author_id'), author_name: nullable('author_name'),
    is_bot: Boolean(value.is_bot), from_webhook: Boolean(value.from_webhook), override_icon_url: nullable('override_icon_url'),
    channel_type: nullable('channel_type'), team_id: nullable('team_id'), subject: nullable('subject'),
    title_locked: Boolean(value.title_locked),
  };
}
