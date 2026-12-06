import type { ThreadMessage } from '../../api/types';

interface ResolvedThreadContext {
  thread_id?: string | null;
}

export async function openThreadForPost(
  post: ThreadMessage,
  onOpenThread: (threadId: string, focusPostId?: string) => void,
  resolveContext: (postId: string) => Promise<ResolvedThreadContext>,
  onNotice?: (message: string) => void,
): Promise<string | null> {
  const rawThreadId = (post as { thread_id?: string }).thread_id;
  const explicitThreadId = post.root_id || (rawThreadId && rawThreadId !== post.id ? rawThreadId : '');
  if (explicitThreadId) {
    onOpenThread(explicitThreadId, post.id);
    return explicitThreadId;
  }
  try {
    const context = await resolveContext(post.id);
    const resolved = context.thread_id || post.id;
    onOpenThread(resolved, post.id);
    return resolved;
  } catch {
    onNotice?.('Сообщение не найдено локально');
    return null;
  }
}
