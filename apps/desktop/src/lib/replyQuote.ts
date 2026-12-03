import type { ThreadMessage } from '../api/types';

export interface ReplyQuote {
  targetId: string;
  author: string;
  excerpt: string;
  missing: boolean;
}

const EXCERPT_LIMIT = 160;

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Однострочный plain text без Markdown-разметки, не длиннее 160 символов. */
function excerpt(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/```[^\n`]*\n?([\s\S]*?)```/g, ' $1 ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, EXCERPT_LIMIT);
}

/** Извлекает цитату только из уже имеющихся данных; сетевых запросов нет. */
export function extractReplyQuote(
  message: ThreadMessage,
  byId: ReadonlyMap<string, ThreadMessage>,
): ReplyQuote | null {
  if (message.id === message.root_id && !message.reply_to_post_id) return null;
  const directId = clean(message.reply_to_post_id);
  const rootId = clean(message.root_id);
  const explicit = directId || Boolean(message.reply_to_missing) ||
    Boolean(clean(message.reply_to_author) || excerpt(message.reply_to_excerpt));
  const targetId = directId || (rootId && rootId !== message.id ? rootId : '');
  if (!targetId && !explicit) return null;

  const target = targetId ? byId.get(targetId) : undefined;
  if (target) {
    return {
      targetId,
      author: clean(target.author) || clean(message.reply_to_author),
      excerpt: excerpt(target.text) || excerpt(message.reply_to_excerpt),
      missing: false,
    };
  }
  const author = clean(message.reply_to_author);
  const textExcerpt = excerpt(message.reply_to_excerpt);
  return {
    targetId,
    author,
    excerpt: textExcerpt,
    missing: message.reply_to_missing === true || (!author && !textExcerpt),
  };
}
