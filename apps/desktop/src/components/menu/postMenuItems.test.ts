import { describe, expect, it } from 'vitest';
import type { ThreadMessage } from '../../api';
import { buildPostMenuItems } from './postMenuItems';

const message = { id: 'p-1', author: 'Аня', text: 'Текст', ts: 1 } as ThreadMessage;

describe('buildPostMenuItems', () => {
  it('keeps the primary level slim and moves secondary actions into post-more', () => {
    const items = buildPostMenuItems({
      message, threadId: 'th-1', mmUrl: 'https://chat.example.com',
      onOpenReactionPicker: () => {}, onOpenThread: () => {},
    });
    expect(items.map((entry) => entry.id)).toEqual([
      'quote-to-draft', 'save-message', 'post-react-menu', 'open-post-thread', 'copy-text', 'copy-link',
      'sep-post-more', 'post-more',
    ]);
    expect(items.filter((entry) => entry.kind === 'separator')).toHaveLength(1);
    const todo = items.find((entry) => entry.id === 'save-message');
    expect(todo).toMatchObject({ testId: 'post-menu-todo', label: 'Добавить в ToDo' });
    expect(todo && todo.kind !== 'separator' ? todo.disabled : undefined).toBeUndefined();
    const react = items.find((entry) => entry.id === 'post-react-menu');
    expect(react).toMatchObject({ keepOpen: true });
    const more = items.find((entry) => entry.id === 'post-more');
    const children = more && more.kind !== 'separator' ? more.children : undefined;
    expect(children?.map((entry) => entry.id)).toEqual([
      'copy-markdown', 'open-post-mm', 'sep-post-copy', 'thread-answered', 'thread-no-reply',
      'thread-reopen', 'thread-pin-toggle', 'sep-post-g3', 'hide-message', 'local-unread-post',
    ]);
    for (const id of ['hide-message', 'local-unread-post']) {
      expect(children?.find((entry) => entry.id === id)).toMatchObject({
        disabled: true, ariaDisabled: true, reason: 'Только на уровне треда',
      });
    }
  });
});
