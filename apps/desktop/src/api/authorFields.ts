// Нормализация полей автора из DTO ядра (REQ-03, AD-009): без подстановки user_id и заглушек.
import type { ThreadMessage } from './types';

declare module './types' {
  interface ThreadMessage {
    author_username?: string;
    hydrate_state?: 'pending' | 'done' | 'failed';
  }
}

export interface AuthorFields {
  author: string;
  author_username?: string;
  hydrate_state?: ThreadMessage['hydrate_state'];
  is_empty_attachment?: boolean;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

export function normalizeAuthorFields(value: Record<string, unknown>): AuthorFields {
  const state = value.hydrate_state;
  const webhook = value.webhook as { is_empty_attachment?: unknown } | null | undefined;
  const empty = value.is_empty_attachment ?? webhook?.is_empty_attachment;
  return {
    author: str(value.author) || str(value.author_name) || str(value.author_display_name),
    author_username: str(value.author_username).replace(/^@/, '') || undefined,
    hydrate_state: state === 'pending' || state === 'done' || state === 'failed' ? state : undefined,
    is_empty_attachment: empty === true ? true : undefined,
  };
}
