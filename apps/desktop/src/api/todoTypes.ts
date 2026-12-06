// Типы клиента ToDo (UX-v21 REQ-05): вынесены из types.ts для соблюдения лимита 300 LOC.
export type TodoKind = 'post' | 'thread';
export type TodoStatusFilter = 'open' | 'done' | 'all';
export type TodoSource = 'manual' | 'migrated_pin';

export interface TodoItem {
  id: string;
  kind: TodoKind;
  channel_id: string;
  channel_display_name: string;
  thread_id: string;
  post_id: string | null;
  title: string;
  author: string;
  preview: string;
  is_reply: boolean;
  note: string | null;
  source: TodoSource;
  created_at: number;
  done_at: number | null;
}

export interface TodoListResponse {
  items: TodoItem[];
  open_count: number;
}

export interface AddTodoPayload {
  kind?: TodoKind;
  post_id?: string;
  thread_id?: string;
  note?: string | null;
}

export interface UpdateTodoPayload {
  done?: boolean;
  note?: string | null;
}

export interface TodoMutationResponse {
  item: TodoItem;
  open_count: number;
}
