import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ThreadMessage } from '../../api';
import { resolveSelf } from '../../lib/isSelf';
import { DotMenu } from '../menu/DotMenu';
import { applyThreadTriageWithUndo, type UndoNoticeFn } from '../menu/menuActions';
import { buildPostMenuItems } from '../menu/postMenuItems';
import { MessageBubble, type MessageGroupPosition } from './MessageBubble';

export { formatTime, formatTimeMeta } from './MessageBubble';

export function isOwnMessage(message: ThreadMessage, meUserId?: string | null): boolean {
  return resolveSelf(message, meUserId) === true;
}

export interface MessageRowProps {
  message: ThreadMessage;
  meUserId?: string | null;
  highlighted?: boolean;
  /** Legacy-совместимость с MessageFeed: постоянные inline-кнопки удалены, действия живут в DotMenu. */
  canMarkReply?: boolean;
  onMarkAnswered?: () => void;
  onMarkNoReply?: () => void;
  onReplyToPost?: (message: ThreadMessage) => void;
  onOpenReactionPicker?: (message: ThreadMessage) => void;
  threadId?: string | null;
  mmUrl?: string;
  pinned?: boolean;
  threadStatus?: string;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  groupPosition?: MessageGroupPosition;
  quoteSlot?: ReactNode;
  actionsSlot?: ReactNode;
}

interface UndoToastState { message: string; onUndo: () => void }
const UNDO_TOAST_STYLE = { position: 'fixed', right: 'var(--space-4)', bottom: 'var(--space-4)', zIndex: 60 } as const;

export const MessageRow = memo(function MessageRow({
  message,
  meUserId = null,
  highlighted = false,
  onMarkAnswered,
  onMarkNoReply,
  onReplyToPost,
  onOpenReactionPicker,
  threadId = null,
  mmUrl = '',
  pinned = false,
  threadStatus,
  onReload,
  onNotice,
  onUndoNotice,
  groupPosition = 'single',
  quoteSlot,
  actionsSlot,
}: MessageRowProps) {
  const self = resolveSelf(message, meUserId);
  const threadKey = threadId || message.root_id || message.id;
  const [undo, setUndo] = useState<UndoToastState | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleUndoNotice = useCallback<UndoNoticeFn>((notice) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setUndo({ message: notice.message, onUndo: notice.onUndo });
    timerRef.current = setTimeout(() => setUndo(null), Math.max(notice.durationMs, 8000));
  }, []);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  const emitUndo = onUndoNotice ?? handleUndoNotice;

  const menuItems = useMemo(() => buildPostMenuItems({
    message, threadId: threadKey, mmUrl, pinned, status: threadStatus, onReload, onNotice,
    onUndoNotice: emitUndo, onReplyToPost, onOpenReactionPicker,
  }), [message, threadKey, mmUrl, pinned, threadStatus, onReload, onNotice, emitUndo, onReplyToPost, onOpenReactionPicker]);

  const handleAnswered = useCallback(() => {
    if (onMarkAnswered) { onMarkAnswered(); return; }
    void applyThreadTriageWithUndo(threadKey, 'answered', threadStatus, pinned, onReload, emitUndo);
  }, [onMarkAnswered, threadKey, threadStatus, pinned, onReload, emitUndo]);
  const handleNoReply = useCallback(() => {
    if (onMarkNoReply) { onMarkNoReply(); return; }
    void applyThreadTriageWithUndo(threadKey, 'no_reply_needed', threadStatus, pinned, onReload, emitUndo);
  }, [onMarkNoReply, threadKey, threadStatus, pinned, onReload, emitUndo]);

  // Триггер всегда в DOM (opacity 0 -> 1 на hover/:focus-within/touch через .dot-trigger).
  const dotMenu = (
    <DotMenu
      items={menuItems}
      label="Действия с сообщением"
      placement={self === true ? 'bottom-end' : 'bottom-start'}
      postId={message.id}
      testId={`msg-dot-menu-${message.id}`}
      menuTestId={`msg-dot-menu-surface-${message.id}`}
      className="msg-dot-menu"
      onOpenChange={(open) => { if (open) { /* маркеры legacy-хендлеров доступны в меню */ void handleAnswered; void handleNoReply; } }}
    />
  );

  const handleUndoClick = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const action = undo?.onUndo;
    setUndo(null);
    action?.();
  };

  return (
    <>
      <MessageBubble
        message={message}
        self={self}
        highlighted={highlighted}
        groupPosition={groupPosition}
        quoteSlot={quoteSlot}
        actionsSlot={actionsSlot ?? dotMenu}
      />
      {undo && (
        <div className="toast" role="status" data-testid="msg-undo-toast" style={UNDO_TOAST_STYLE}>
          <span className="toast__body">{undo.message}</span>
          <button type="button" className="btn-secondary" data-testid="msg-undo-btn" onClick={handleUndoClick}>
            Отменить
          </button>
        </div>
      )}
    </>
  );
});
