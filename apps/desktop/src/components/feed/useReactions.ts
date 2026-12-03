import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { subscribeEvents } from '../../api/client';
import { togglePostReaction } from '../../api/reactions';
import type { PostReactionSummary } from '../../api/types';
import { canonicalEmojiName } from '../emoji/shortcodeMap';

export interface ReactionsContextValue {
  byPostId: Readonly<Record<string, PostReactionSummary[]>>;
  pendingKeys: ReadonlySet<string>;
  toggleReaction: (postId: string, emojiName: string, currentList?: readonly PostReactionSummary[]) => Promise<void>;
}

const DEFAULT_CTX: ReactionsContextValue = {
  byPostId: {},
  pendingKeys: new Set(),
  toggleReaction: async () => {},
};

export const ReactionsContext = createContext<ReactionsContextValue>(DEFAULT_CTX);

function optimisticUpdate(
  list: readonly PostReactionSummary[],
  emojiName: string,
  action: 'add' | 'remove',
): PostReactionSummary[] {
  const canonical = canonicalEmojiName(emojiName);
  const existing = list.find((r) => canonicalEmojiName(r.emoji_name) === canonical);
  if (action === 'add') {
    if (existing) {
      if (existing.me) return [...list];
      return list.map((r) => (r === existing ? { ...r, me: true, count: r.count + 1 } : r));
    }
    return [{ emoji_name: canonical, count: 1, me: true }, ...list];
  }
  if (!existing) return [...list];
  const nextCount = Math.max(0, existing.count - 1);
  if (nextCount === 0) return list.filter((r) => r !== existing);
  return list.map((r) => (r === existing ? { ...r, me: false, count: nextCount } : r));
}

export function useReactions(onNotice?: (msg: string) => void): ReactionsContextValue {
  const [byPostId, setByPostId] = useState<Record<string, PostReactionSummary[]>>({});
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set());

  useEffect(() => subscribeEvents((ev) => {
    if (ev?.type !== 'reaction.updated') return;
    const raw = ev as unknown as { post_id?: unknown; reactions?: unknown };
    if (typeof raw.post_id !== 'string' || !Array.isArray(raw.reactions)) return;
    const pid = raw.post_id;
    setByPostId((prev) => ({ ...prev, [pid]: raw.reactions as PostReactionSummary[] }));
  }), []);

  const toggleReaction = useCallback(async (
    postId: string,
    emojiName: string,
    currentList?: readonly PostReactionSummary[],
  ) => {
    const canonical = canonicalEmojiName(emojiName);
    const key = `${postId}:${canonical}`;
    if (!postId || !canonical || pendingKeys.has(key)) return;

    const baseList = byPostId[postId] ?? currentList ?? [];
    const existing = baseList.find((r) => canonicalEmojiName(r.emoji_name) === canonical);
    const action: 'add' | 'remove' = existing?.me ? 'remove' : 'add';

    setPendingKeys((prev) => new Set(prev).add(key));
    setByPostId((prev) => ({ ...prev, [postId]: optimisticUpdate(baseList, canonical, action) }));
    try {
      const res = await togglePostReaction(postId, canonical, action);
      if (res.cancelled || !res.ok) {
        setByPostId((prev) => ({ ...prev, [postId]: [...baseList] }));
        if (!res.cancelled && res.error) onNotice?.(res.error);
        return;
      }
      if (Array.isArray(res.reactions)) {
        setByPostId((prev) => ({ ...prev, [postId]: res.reactions! }));
      }
    } catch (err) {
      setByPostId((prev) => ({ ...prev, [postId]: [...baseList] }));
      onNotice?.(err instanceof Error ? err.message : String(err));
    } finally {
      setPendingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, [byPostId, pendingKeys, onNotice]);

  return { byPostId, pendingKeys, toggleReaction };
}

export function useReactionsContext() {
  return useContext(ReactionsContext);
}
