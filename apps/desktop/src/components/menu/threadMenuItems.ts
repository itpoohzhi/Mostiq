// Пункты меню чата/треда: только реально существующие локальные действия ядра.
// Ни одного write-пункта Mattermost (правки, удаления, реакций, пересылки, серверных пинов и read-отметок) — даже disabled.
import { pinEntity, unpinEntity } from '../../api/pins';
import type { MenuActionItem, MenuSeparatorItem } from './MenuSurface';
import { formatLlmReason } from '../../lib/statusLabels';
import { apiFetch } from '../../api/client';
import { getCachedTodoForThread, toggleThreadTodo } from '../../api/todo';
import { enrichThreadPassport, explainThread } from '../../api/threads';
import {
  applyMuteWithUndo, applyThreadTriageWithUndo, appendReplyQuoteToDraft,
  buildSafePermalink, copyToClipboardSafe, openSafeExternal, UNDO_WINDOW_MS,
  type MenuMuteScope, type ThreadMenuAction, type UndoNoticeFn,
} from './menuActions';
import { resolveTriageExplainText } from '../threadHeaderModel';

export interface ThreadMenuItem extends MenuActionItem { ariaDisabled?: boolean }
export type ThreadMenuEntry = ThreadMenuItem | MenuSeparatorItem;

export interface ThreadMenuContext {
  threadId: string;
  mmUrl?: string; postId?: string;
  channelId?: string; userId?: string;
  pinned?: boolean; uiPinned?: boolean; status?: string;
  lastIsMe?: boolean; needsReplyReason?: string | null; postsCount?: number;
  channelNotifyEnabled?: boolean;
  enriching?: boolean;
  llmAvailable?: boolean; llmStatusReason?: string | null;
  quoteAuthor?: string; quoteText?: string;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  onShowTechDetails?: (threadId: string) => void;
  onSummarize?: () => void;
  onExplain?: () => void;
  onTriage?: (action: ThreadMenuAction) => void;
  onOpenPassport?: () => void;
}

const NO_TARGET_REASON = 'Недостаточно данных о цели';
const NO_MM_REASON = 'URL Mattermost не настроен или небезопасен';

function formatExplainNotice(raw: unknown): string {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof rec.why_hidden === 'string' && rec.why_hidden) return rec.why_hidden;
  if (typeof rec.reason === 'string' && rec.reason) return rec.reason;
  if (rec.decision && typeof rec.decision === 'object') {
    const r = (rec.decision as Record<string, unknown>).reason;
    if (typeof r === 'string' && r) return r;
  }
  return typeof rec.decision === 'string' && rec.decision ? rec.decision : 'Explain: правил скрытия не найдено';
}

function buildMuteSubmenu({ threadId, channelId = '', userId = '', onReload, onNotice, onUndoNotice }: ThreadMenuContext): ThreadMenuItem {
  const targets = { threadId, channelId, userId };
  const mute = (scope: MenuMuteScope, label: string, hasTarget: boolean): ThreadMenuItem => ({
    id: `mute-${scope}`, label, disabled: !hasTarget, reason: hasTarget ? undefined : NO_TARGET_REASON,
    onSelect: () => { void applyMuteWithUndo(scope, targets, onReload, onUndoNotice); },
  });
  return {
    id: 'mute', label: 'Мьют', children: [
      mute('thread', 'Тред', Boolean(threadId)),
      mute('user_in_channel', 'Пользователь в канале', Boolean(userId && channelId)),
      mute('user_global', 'Глобально', Boolean(userId)),
      mute('channel', 'Канал', Boolean(channelId)),
      { kind: 'separator', id: 'sep-explain' },
      {
        id: 'explain', label: 'Explain — почему скрыт',
        onSelect: () => {
          void explainThread(threadId).then((r) => onNotice?.(formatExplainNotice(r))).catch(() => onNotice?.('Explain недоступен'));
        },
      },
    ],
  };
}

function buildChannelNotifySubmenu({ channelId = '', channelNotifyEnabled = true, onReload, onNotice }: ThreadMenuContext): ThreadMenuItem {
  const notify = (enabled: boolean): ThreadMenuItem => ({
    id: enabled ? 'channel-notify-on' : 'channel-notify-off',
    label: enabled ? 'Включены' : 'Выключены',
    checked: channelNotifyEnabled === enabled,
    onSelect: () => {
      if (!channelId) return;
      void apiFetch(`/channels/${encodeURIComponent(channelId)}/notifications`, {
        method: 'PATCH', body: { notify_enabled: enabled ? 1 : 0 },
      }).then(() => { onReload?.(); }).catch(() => onNotice?.('Не удалось изменить уведомления канала'));
    },
  });
  return {
    id: 'channel-notify', label: 'Уведомления канала', disabled: !channelId,
    reason: channelId ? undefined : 'Канал треда неизвестен', children: [notify(true), notify(false)],
  };
}

function buildLinkItems(permalink: string, onNotice?: (message: string) => void): ThreadMenuEntry[] {
  return [
    {
      id: 'copy-mm-link', label: 'Скопировать ссылку MM', disabled: !permalink, reason: permalink ? undefined : NO_MM_REASON,
      onSelect: () => {
        void copyToClipboardSafe(permalink).then((ok) => onNotice?.(ok ? 'Ссылка скопирована' : 'Не удалось скопировать ссылку'));
      },
    },
    {
      id: 'open-mm', label: 'Открыть в Mattermost', disabled: !permalink, reason: permalink ? undefined : NO_MM_REASON,
      onSelect: () => {
        void openSafeExternal(permalink).then((ok) => { if (!ok) onNotice?.('Мост открытия ссылок недоступен'); });
      },
    },
  ];
}

function buildTriageItems({ threadId, pinned = false, status, lastIsMe, needsReplyReason, quoteAuthor, quoteText, onReload, onNotice, onUndoNotice, onTriage }: ThreadMenuContext): ThreadMenuEntry[] {
  const explainReason = (lastIsMe || needsReplyReason || status === 'answered' || status === 'no_reply_needed')
    ? resolveTriageExplainText({ status, lastIsMe, needsReplyReason })
    : undefined;
  const triage = (id: string, label: string, action: ThreadMenuAction, extra?: Partial<ThreadMenuItem>): ThreadMenuItem => ({
    id, label, ...extra,
    onSelect: () => {
      if (onTriage) { onTriage(action); return; }
      void applyThreadTriageWithUndo(threadId, action, status, pinned, onReload, onUndoNotice);
    },
  });
  const replyGuard: Partial<ThreadMenuItem> = lastIsMe
    ? { disabled: true, ariaDisabled: true, reason: explainReason }
    : (explainReason ? { reason: explainReason } : {});
  const quote: ThreadMenuEntry[] = quoteText ? [{
    id: 'quote-to-draft', label: 'Цитировать в черновик',
    onSelect: () => { appendReplyQuoteToDraft(threadId, quoteAuthor ?? '', quoteText); onNotice?.('Цитата добавлена в локальный черновик'); },
  }] : [];
  const inTodo = pinned || Boolean(getCachedTodoForThread(threadId));
  const todoItem: ThreadMenuItem = {
    id: 'pin-toggle',
    testId: 'thread-menu-todo',
    label: inTodo ? 'Убрать из ToDo' : 'Добавить в ToDo',
    onSelect: () => {
      void toggleThreadTodo(threadId, inTodo).then((res) => {
        onReload?.();
        onUndoNotice?.({
          message: res.inTodo ? 'Добавлено в ToDo' : 'Убрано из ToDo',
          durationMs: UNDO_WINDOW_MS,
          onUndo: () => { void toggleThreadTodo(threadId, res.inTodo).then(() => onReload?.()).catch(() => {}); },
        });
      }).catch(() => onNotice?.('Не удалось обновить ToDo'));
    },
  };
  return [
    todoItem,
    ...quote, { kind: 'separator', id: 'sep-triage' },
    triage('answered', 'Ответил', 'answered', replyGuard),
    triage('no-reply', 'Без ответа', 'no_reply_needed', replyGuard),
    triage('reopen', 'Вернуть в «Нужен ответ»', 'reopen'), triage('done', 'Готово', 'done'), triage('snooze', 'Отложить', 'snooze'),
  ];
}

export function buildThreadMenuItems(ctx: ThreadMenuContext): ThreadMenuEntry[] {
  const { threadId, mmUrl = '', onReload, onNotice } = ctx;
  const permalink = buildSafePermalink(mmUrl, ctx.postId || threadId);
  return [
    ...buildTriageItems(ctx),
    { id: 'thread-ui-pin-toggle', testId: 'thread-menu-pin', label: ctx.uiPinned ? 'Открепить' : 'Закрепить', onSelect: () => {
      void (ctx.uiPinned ? unpinEntity : pinEntity)('thread', threadId)
        .then(() => { onReload?.(); onNotice?.(ctx.uiPinned ? 'Тред откреплён' : 'Тред закреплён'); })
        .catch(() => onNotice?.('Не удалось изменить закрепление треда'));
    } },
    { kind: 'separator', id: 'sep-mute' },
    buildMuteSubmenu(ctx),
    buildChannelNotifySubmenu(ctx),
    {
      id: 'ai-summary', label: ctx.enriching ? 'Саммари…' : 'AI-саммаризация треда',
      disabled: Boolean(ctx.enriching) || ctx.llmAvailable === false,
      ariaDisabled: Boolean(ctx.enriching) || ctx.llmAvailable === false,
      reason: ctx.llmAvailable === false ? formatLlmReason(ctx.llmStatusReason, 'LLM недоступен — саммаризация отключена') : undefined,
      onSelect: () => {
        if (ctx.llmAvailable === false || ctx.enriching) return;
        if (ctx.onSummarize) { ctx.onSummarize(); return; }
        void enrichThreadPassport(threadId)
          .then(() => { onReload?.(); onNotice?.('Саммаризация треда обновлена'); })
          .catch(() => onNotice?.('Ошибка саммаризации — проверьте Настройки → LLM'));
      },
    },
    ...(ctx.onExplain ? [{
      id: 'open-llm-explain', label: 'Explain (настройки/статус)',
      onSelect: () => { ctx.onExplain?.(); },
    }] : []),
    { kind: 'separator', id: 'sep-links' },
    ...buildLinkItems(permalink, onNotice),
    ...(ctx.onOpenPassport ? [{
      id: 'open-passport', label: 'Паспорт треда',
      onSelect: () => { ctx.onOpenPassport?.(); },
    }] : []),
    { kind: 'separator', id: 'sep-tech' },
    {
      id: 'copy-thread-id', label: 'Скопировать ID треда', disabled: !threadId,
      onSelect: () => {
        void copyToClipboardSafe(threadId).then((ok) => onNotice?.(ok ? 'ID треда скопирован' : 'Не удалось скопировать ID'));
      },
    },
    {
      id: 'thread-tech-details', label: 'Технические сведения', disabled: !threadId,
      onSelect: () => {
        if (ctx.onShowTechDetails) { ctx.onShowTechDetails(threadId); return; }
        void apiFetch<Record<string, unknown>>(`/threads/${encodeURIComponent(threadId)}/diagnostics`)
          .then((d) => onNotice?.(`Постов: ${d.post_count ?? '—'}, needs_reply: ${d.needs_reply ?? '—'}`))
          .catch(() => onNotice?.('Технические сведения недоступны'));
      },
    },
    { kind: 'separator', id: 'sep-g3' },
    {
      id: 'local-unread', label: 'Локально непрочитанное (тред)', disabled: true, ariaDisabled: true,
      reason: 'Отдельная отметка непрочитанности треда не поддерживается ядром',
      nextStep: 'Вернуть в «Нужен ответ»',
    },
  ];
}
