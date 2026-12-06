// Список ToDo в левой панели (UX-v21 REQ-05): фильтры Активные/Выполненные, Corner Anchoring, SSE-обновление.
import { useCallback, useEffect, useState } from 'react';
import { subscribeEvents } from '../../api';
import {
  deleteTodo, listTodos, subscribeTodoCache, updateTodo,
  type TodoItem, type TodoStatusFilter,
} from '../../api/todo';
import { formatSearchTime } from '../../lib/searchCardFormat';
import './todo-list.css';

export interface TodoListProps {
  onSelectTarget?: (item: TodoItem) => void;
  onOpenCountChange?: (count: number) => void;
}

export function TodoList({ onSelectTarget, onOpenCountChange }: TodoListProps) {
  const [filter, setFilter] = useState<TodoStatusFilter>('open');
  const [items, setItems] = useState<TodoItem[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (status: TodoStatusFilter) => {
    setLoading(true);
    try {
      const res = await listTodos(status);
      setItems(res.items);
      onOpenCountChange?.(res.open_count);
    } catch {
      // Старый Core или недоступность сети: сохраняем текущее состояние без падения UI.
    } finally {
      setLoading(false);
    }
  }, [onOpenCountChange]);

  useEffect(() => {
    void load(filter);
  }, [filter, load]);

  useEffect(() => {
    const unsubSse = subscribeEvents((ev) => {
      if (ev?.type === 'todo.changed') void load(filter);
    });
    const unsubLocal = subscribeTodoCache(() => {
      void load(filter);
    });
    return () => {
      unsubSse();
      unsubLocal();
    };
  }, [filter, load]);

  const handleToggleDone = async (item: TodoItem) => {
    try {
      const res = await updateTodo(item.id, { done: item.done_at == null });
      onOpenCountChange?.(res.open_count);
      await load(filter);
    } catch {
      // Ошибку сети не пробрасываем в unhandled rejection.
    }
  };

  const handleDelete = async (item: TodoItem) => {
    try {
      await deleteTodo(item.id);
      await load(filter);
    } catch {
      // Игнорируем сбой удаления в UI-слое.
    }
  };

  const handleOpen = (item: TodoItem) => {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('mostiq:open-target', {
        detail: {
          channelId: item.channel_id,
          threadId: item.kind === 'thread' ? item.thread_id : (item.is_reply ? item.thread_id : undefined),
          postId: item.post_id || undefined,
          highlight: true,
        },
      }));
    }
    onSelectTarget?.(item);
  };

  return (
    <section className="todo-panel" data-testid="todo-list" aria-label="Список задач ToDo">
      <div className="todo-filters" role="tablist" aria-label="Фильтр ToDo">
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'open'}
          data-testid="todo-filter-open"
          className={filter === 'open' ? 'todo-filter-btn is-active' : 'todo-filter-btn'}
          onClick={() => setFilter('open')}
        >
          Активные
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'done'}
          data-testid="todo-filter-done"
          className={filter === 'done' ? 'todo-filter-btn is-active' : 'todo-filter-btn'}
          onClick={() => setFilter('done')}
        >
          Выполненные
        </button>
      </div>
      <div className="todo-items">
        {!loading && items.length === 0 && (
          <p className="todo-empty">
            {filter === 'open' ? 'Список ToDo пуст — добавьте сообщение или тред через меню «…»' : 'Нет выполненных задач'}
          </p>
        )}
        {items.map((item) => {
          const done = item.done_at != null;
          const timeText = formatSearchTime(item.created_at);
          return (
            <article key={item.id} className={done ? 'todo-item is-done' : 'todo-item'} data-testid="todo-item" data-todo-id={item.id}>
              <button type="button" className="todo-item__nav" data-testid="todo-item-open" onClick={() => handleOpen(item)}>
                <span className="todo-item__title">{item.title || item.preview}</span>
                {item.preview && item.preview !== item.title && (
                  <span className="todo-item__preview">{item.preview}</span>
                )}
                {item.author && <span className="todo-item__author">{item.author}</span>}
              </button>
              <div className="todo-item__actions">
                <input
                  type="checkbox"
                  data-testid="todo-item-toggle"
                  aria-label={done ? 'Вернуть в активные' : 'Отметить выполненным'}
                  checked={done}
                  onChange={() => void handleToggleDone(item)}
                />
                <button
                  type="button"
                  className="todo-item__delete"
                  data-testid="todo-item-delete"
                  aria-label="Удалить из ToDo"
                  onClick={() => void handleDelete(item)}
                >
                  ×
                </button>
              </div>
              <div className="todo-item__place">
                <span className="todo-item__kind">{item.kind === 'thread' ? 'Тред' : 'Сообщение'}</span>
                <span>#{item.channel_display_name || item.channel_id}</span>
              </div>
              {timeText && <time className="todo-item__time tabular-nums">{timeText}</time>}
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default TodoList;
