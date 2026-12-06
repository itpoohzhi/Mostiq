import { useCallback, useEffect, useState } from 'react';
import { subscribeEvents } from '../api/client';
import { fetchChannelPosts } from '../api/channelFeed';
import type { ThreadMessage } from '../api/types';

export interface ReplyTarget {
  postId: string;
  threadId: string;
  author: string;
  excerpt: string;
}

export interface UseChannelFeedResult {
  posts: ThreadMessage[];
  hasMoreBefore: boolean;
  loading: boolean;
  error: string | null;
  replyTarget: ReplyTarget | null;
  setReplyTarget: (target: ReplyTarget | null) => void;
  clearReplyTarget: () => void;
  reload: () => void;
  loadMore: () => Promise<void>;
}

export function useChannelFeed(channelId: string | null, aroundPostId?: string): UseChannelFeedResult {
  const [posts, setPosts] = useState<ThreadMessage[]>([]);
  const [hasMoreBefore, setHasMoreBefore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ReplyTarget | null>(null);
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const clearReplyTarget = useCallback(() => setReplyTarget(null), []);

  useEffect(() => {
    setReplyTarget(null);
    // Посты прошлого канала не должны попасть в MessageFeed нового (иначе ложный SSE-append/«N новых»).
    setPosts((prev) => (prev.length ? [] : prev));
    setHasMoreBefore(false);
  }, [channelId]);

  useEffect(() => {
    if (!channelId) {
      setPosts([]);
      setHasMoreBefore(false);
      setError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    void fetchChannelPosts(channelId, { limit: 100, aroundPostId })
      .then((res) => {
        if (!alive) return;
        setPosts(Array.isArray(res.posts) ? res.posts : []);
        setHasMoreBefore(Boolean(res.has_more_before));
        setError(null);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [channelId, nonce, aroundPostId]);

  const loadMore = useCallback(async () => {
    if (!channelId || loading || !hasMoreBefore) return;
    const oldestTs = posts[0]?.ts;
    if (!oldestTs) return;
    setLoading(true);
    try {
      const res = await fetchChannelPosts(channelId, { limit: 100, before: oldestTs });
      const older = Array.isArray(res.posts) ? res.posts : [];
      setPosts((prev) => {
        const seen = new Set(prev.map((post) => post.id));
        return [...older.filter((post) => post?.id && !seen.has(post.id)), ...prev];
      });
      setHasMoreBefore(Boolean(res.has_more_before));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [channelId, loading, hasMoreBefore, posts]);

  useEffect(() => {
    if (!channelId) return undefined;
    return subscribeEvents((ev) => {
      const t = ev?.type;
      if (t !== 'posts.created' && t !== 'thread_updated' && t !== 'threads.updated' && t !== 'reaction.updated') return;
      const evCh = (ev as { channel_id?: string }).channel_id;
      if (!evCh || evCh === channelId) reload();
    });
  }, [channelId, reload]);

  return {
    posts,
    hasMoreBefore,
    loading,
    error,
    replyTarget,
    setReplyTarget,
    clearReplyTarget,
    reload,
    loadMore,
  };
}
