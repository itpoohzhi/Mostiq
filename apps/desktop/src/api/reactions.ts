import { apiFetch } from './client';
import type { PostReactionSummary } from './types';

export type ReactionAction = 'add' | 'remove';

export interface ReactionResult {
  ok: boolean;
  cancelled?: boolean;
  reactions?: PostReactionSummary[];
  code?: string;
  error?: string;
}

export async function togglePostReaction(
  postId: string,
  emojiName: string,
  action: ReactionAction,
): Promise<ReactionResult> {
  const mm = typeof window !== 'undefined' ? window.mostiq : undefined;
  const fn = mm?.mmReaction;
  if (typeof fn === 'function') {
    return fn({ postId, emojiName, action });
  }
  return {
    ok: false,
    code: 'REACTION_IPC_UNAVAILABLE',
    error: 'Electron IPC mm:reaction недоступен для записи реакции в Mattermost',
  };
}

export async function fetchPostReactions(postId: string): Promise<PostReactionSummary[]> {
  const res = await apiFetch<{ reactions?: PostReactionSummary[] }>(`/posts/${encodeURIComponent(postId)}/reactions`);
  return Array.isArray(res?.reactions) ? res.reactions : [];
}
