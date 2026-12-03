import type { ThreadMessage } from '../../api/types';

interface ResolvedThreadContext {
  thread_id?: string | null;
}

export async function openThreadForPost(
  post: ThreadMessage,
  onOpenThread: (threadId: string, focusPostId?: string) => void,
  resolveContext: (postId: string) => Promise<ResolvedThreadContext>,
  onNotice?: (message: string) => void,
): Promise<void> {
  const threadId = post.root_id || (post as { thread_id?: string }).thread_id;
  if (threadId) {
    onOpenThread(threadId, post.id);
    return;
  }
  try {
    const context = await resolveContext(post.id);
    onOpenThread(context.thread_id || post.id, post.id);
  } catch {
    onNotice?.('Сообщение не найдено локально');
  }
}
