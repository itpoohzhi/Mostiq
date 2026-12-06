// Пункты меню отдельного сообщения: только реально существующие локальные действия ядра.
// Ни одного write-пункта Mattermost (Edit/Delete/Reactions/Forward/MM-Pin/Report) — даже disabled.
// Пермалинк строится строго через buildSafePermalink(mmUrl, post.id); props.permalink игнорируется.
import type { ThreadMessage } from '../../api';
import { getCachedTodoForPost, togglePostTodo } from '../../api/todo';
import type { MenuActionItem, MenuSeparatorItem } from './MenuSurface';
import {
  appendReplyQuoteToDraft, applyThreadTriageWithUndo, buildSafePermalink,
  copyToClipboardSafe, openSafeExternal, type ThreadTriageAction, type UndoNoticeFn,
} from './menuActions';

export interface PostMenuItem extends MenuActionItem { ariaDisabled?: boolean }
export type PostMenuEntry = PostMenuItem | MenuSeparatorItem;

export interface PostMenuContext {
  message: ThreadMessage;
  threadId: string;
  mmUrl?: string;
  pinned?: boolean;
  isTodo?: boolean;
  status?: string;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  onReplyToPost?: (message: ThreadMessage) => void;
  onOpenReactionPicker?: (message: ThreadMessage) => void;
  onOpenThread?: (threadId: string) => void;
  onToggleTodo?: (message: ThreadMessage) => void;
}

const NO_MM_REASON = 'URL Mattermost не настроен или небезопасен';
const NO_TEXT_REASON = 'Сообщение не содержит текста';
const G3_REASON = 'Только на уровне треда';
const G3_NEXT_STEP = '';

/** Подхватывает цитату контролируемым textarea DraftComposer (native setter + input) и фокусирует его. */
function syncAndFocusDraft(value: string): void {
  if (typeof document === 'undefined' || typeof HTMLTextAreaElement === 'undefined') return;
  const el = document.querySelector<HTMLTextAreaElement>('[data-testid="draft-composer-input"]');
  if (!el || el.disabled) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  if (setter) setter.call(el, value); else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  const end = el.value.length;
  el.setSelectionRange(end, end);
}

function buildQuoteItem({ message, threadId, onNotice, onReplyToPost }: PostMenuContext): PostMenuItem {
  return {
    id: 'quote-to-draft', label: 'Ответить / цитировать',
    onSelect: () => {
      if (onReplyToPost) { onReplyToPost(message); return; }
      const next = appendReplyQuoteToDraft(threadId, message.author, message.text);
      if (next) {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => syncAndFocusDraft(next));
        else syncAndFocusDraft(next);
      }
      onNotice?.('Цитата добавлена в локальный черновик');
    },
  };
}

function buildThreadTriageItems(ctx: PostMenuContext): PostMenuEntry[] {
  const { threadId, pinned = false, status, onReload, onUndoNotice } = ctx;
  const triage = (id: string, label: string, action: ThreadTriageAction): PostMenuItem => ({
    id, label,
    onSelect: () => { void applyThreadTriageWithUndo(threadId, action, status, pinned, onReload, onUndoNotice); },
  });
  return [
    triage('thread-answered', 'Весь тред (локально): Ответил', 'answered'),
    triage('thread-no-reply', 'Весь тред (локально): Без ответа', 'no_reply_needed'),
    triage('thread-reopen', 'Вернуть тред в «Нужен ответ»', 'reopen'),
    triage('thread-pin-toggle', pinned ? 'Открепить тред (локально)' : 'Закрепить тред (локально)', pinned ? 'unpin' : 'pin'),
  ];
}

function buildCopyAndLinkItems(ctx: PostMenuContext, permalink: string): PostMenuEntry[] {
  const { message, onNotice } = ctx;
  const copy = (id: string, label: string, value: string, ok: string, reason?: string): PostMenuItem => ({
    id, label, disabled: !value, reason: value ? undefined : reason,
    onSelect: () => { void copyToClipboardSafe(value).then((done) => onNotice?.(done ? ok : 'Не удалось скопировать')); },
  });
  return [
    copy('copy-text', 'Копировать текст', message.text, 'Текст скопирован', NO_TEXT_REASON),
    copy('copy-markdown', 'Копировать Markdown', message.text, 'Markdown скопирован', NO_TEXT_REASON),
    copy('copy-link', 'Копировать ссылку', permalink, 'Ссылка скопирована', NO_MM_REASON),
    {
      id: 'open-post-mm', label: 'Открыть пост в Mattermost',
      disabled: !permalink, reason: permalink ? undefined : NO_MM_REASON,
      onSelect: () => { void openSafeExternal(permalink).then((ok) => { if (!ok) onNotice?.('Мост открытия ссылок недоступен'); }); },
    },
  ];
}

function buildPostTodoItem(ctx: PostMenuContext): PostMenuItem {
  const inTodo = ctx.isTodo ?? Boolean(getCachedTodoForPost(ctx.message.id));
  return {
    id: 'save-message',
    testId: 'post-menu-todo',
    label: inTodo ? 'Убрать из ToDo' : 'Добавить в ToDo',
    onSelect: () => {
      if (ctx.onToggleTodo) { ctx.onToggleTodo(ctx.message); return; }
      void togglePostTodo(ctx.message.id)
        .then((res) => {
          ctx.onNotice?.(res.inTodo ? 'Добавлено в ToDo' : 'Убрано из ToDo');
          ctx.onReload?.();
        })
        .catch(() => ctx.onNotice?.('Не удалось обновить ToDo'));
    },
  };
}

/** G3: post-level локального скрытия/unread в ядре нет — пункты только объясняют ограничение. */
function buildUnsupportedItems(): PostMenuEntry[] {
  return [
    { id: 'hide-message', label: 'Скрыть сообщение', disabled: true, ariaDisabled: true, reason: G3_REASON, nextStep: G3_NEXT_STEP || undefined },
    { id: 'local-unread-post', label: 'Локально непрочитанное (пост)', disabled: true, ariaDisabled: true, reason: G3_REASON, nextStep: G3_NEXT_STEP || undefined },
  ];
}

export function buildPostMenuItems(ctx: PostMenuContext): PostMenuEntry[] {
  const permalink = buildSafePermalink(ctx.mmUrl ?? '', ctx.message.id);
  const [copyText, copyMarkdown, copyLink, openMm] = buildCopyAndLinkItems(ctx, permalink);
  return [
    buildQuoteItem(ctx),
    buildPostTodoItem(ctx),
    {
      id: 'post-react-menu', label: 'Реакция…', keepOpen: true,
      disabled: !ctx.onOpenReactionPicker,
      ariaDisabled: !ctx.onOpenReactionPicker || undefined,
      reason: ctx.onOpenReactionPicker ? undefined : 'Реакции недоступны в этом просмотре',
      onSelect: () => { ctx.onOpenReactionPicker?.(ctx.message); },
    },
    ...(ctx.onOpenThread && ctx.threadId ? [{ id: 'open-post-thread', label: 'Открыть тред', onSelect: () => ctx.onOpenThread?.(ctx.threadId) }] : []),
    copyText,
    copyLink,
    { kind: 'separator', id: 'sep-post-more' },
    {
      id: 'post-more', label: 'Ещё ▸',
      children: [
        copyMarkdown, openMm,
        { kind: 'separator', id: 'sep-post-copy' },
        ...buildThreadTriageItems(ctx),
        { kind: 'separator', id: 'sep-post-g3' },
        ...buildUnsupportedItems(),
      ],
    },
  ];
}
