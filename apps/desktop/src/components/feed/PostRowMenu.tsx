import { memo, useMemo, type RefObject } from 'react';
import type { ThreadMessage } from '../../api';
import type { SelfState } from '../../lib/feedGrouping';
import { DotMenu } from '../menu/DotMenu';
import type { ThreadTriageAction, UndoNoticeFn } from '../menu/menuActions';
import { buildPostMenuItems, type PostMenuEntry } from '../menu/postMenuItems';

const TRIAGE_BY_ID: Readonly<Record<string, ThreadTriageAction>> = {
  'thread-answered': 'answered',
  'thread-no-reply': 'no_reply_needed',
  'thread-reopen': 'reopen',
};

export interface PostRowMenuProps {
  message: ThreadMessage;
  threadKey: string;
  mmUrl: string;
  pinned: boolean;
  threadStatus?: string;
  self: SelfState;
  scrollRef: RefObject<HTMLDivElement | null>;
  onQuoteToDraft?: (message: ThreadMessage) => void;
  onReplyToPost?: (message: ThreadMessage) => void;
  onOpenReactionPicker?: (message: ThreadMessage) => void;
  onOpenThread?: (threadId: string) => void;
  onTriageThread?: (action: ThreadTriageAction) => void;
  onMarkAnswered?: () => void;
  onMarkNoReply?: () => void;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice: UndoNoticeFn;
}

export const PostRowMenu = memo(function PostRowMenu({
  message, threadKey, mmUrl, pinned, threadStatus, self, scrollRef,
  onQuoteToDraft, onReplyToPost, onOpenReactionPicker, onOpenThread,
  onTriageThread, onMarkAnswered, onMarkNoReply, onReload, onNotice, onUndoNotice,
}: PostRowMenuProps) {
  const items = useMemo<PostMenuEntry[]>(() => buildPostMenuItems({
    message, threadId: threadKey, mmUrl, pinned, status: threadStatus,
    onReload, onNotice, onUndoNotice, onReplyToPost, onOpenReactionPicker, onOpenThread,
  }).map((entry) => {
    if (entry.kind === 'separator') return entry;
    if (entry.id === 'quote-to-draft' && onQuoteToDraft) {
      return { ...entry, onSelect: () => { entry.onSelect?.(); onQuoteToDraft(message); } };
    }
    const action = entry.id === 'thread-pin-toggle' ? (pinned ? 'unpin' : 'pin') : TRIAGE_BY_ID[entry.id];
    if (action && onTriageThread) return { ...entry, onSelect: () => onTriageThread(action) };
    if (entry.id === 'thread-answered' && onMarkAnswered) return { ...entry, onSelect: onMarkAnswered };
    if (entry.id === 'thread-no-reply' && onMarkNoReply) return { ...entry, onSelect: onMarkNoReply };
    return entry;
  }), [message, threadKey, mmUrl, pinned, threadStatus, onReload, onNotice, onUndoNotice, onReplyToPost, onOpenReactionPicker, onOpenThread, onQuoteToDraft, onTriageThread, onMarkAnswered, onMarkNoReply]);

  return (
    <DotMenu
      items={items}
      label="Действия с сообщением"
      placement={self === true ? 'bottom-end' : 'bottom-start'}
      postId={message.id}
      rowKey={message.id}
      ownerScrollRef={scrollRef}
      testId={`msg-dot-menu-${message.id}`}
      menuTestId={`msg-dot-menu-surface-${message.id}`}
      className="msg-dot-menu"
    />
  );
});
