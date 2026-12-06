import { memo, useEffect, useMemo, useState, type RefObject } from 'react';
import type { ThreadMessage } from '../../api';
import { getCachedTodoForPost, subscribeTodoCache } from '../../api/todo';
import type { SelfState } from '../../lib/feedGrouping';
import { DotMenu } from '../menu/DotMenu';
import type { ThreadTriageAction, UndoNoticeFn } from '../menu/menuActions';
import { buildPostMenuItems, type PostMenuEntry } from '../menu/postMenuItems';
import { canonicalEmojiName } from '../emoji/shortcodeMap';
import { MenuQuickReactions } from './MenuQuickReactions';
import { useReactionsContext } from './useReactions';

const TRIAGE_BY_ID: Readonly<Record<string, ThreadTriageAction>> = {
  'thread-answered': 'answered', 'thread-no-reply': 'no_reply_needed', 'thread-reopen': 'reopen',
};

export interface PostRowMenuProps {
  message: ThreadMessage; threadKey: string; mmUrl: string; pinned: boolean; threadStatus?: string;
  self: SelfState; scrollRef: RefObject<HTMLDivElement | null>;
  onQuoteToDraft?: (message: ThreadMessage) => void; onReplyToPost?: (message: ThreadMessage) => void;
  onOpenReactionPicker?: (message: ThreadMessage) => void; onOpenThread?: (threadId: string) => void;
  onTriageThread?: (action: ThreadTriageAction) => void; onMarkAnswered?: () => void;
  onMarkNoReply?: () => void; onReload?: () => void; onNotice?: (message: string) => void;
  onUndoNotice: UndoNoticeFn;
}

export const PostRowMenu = memo(function PostRowMenu({
  message, threadKey, mmUrl, pinned, threadStatus, self, scrollRef,
  onQuoteToDraft, onReplyToPost, onOpenReactionPicker, onOpenThread,
  onTriageThread, onMarkAnswered, onMarkNoReply, onReload, onNotice, onUndoNotice,
}: PostRowMenuProps) {
  const { toggleReaction } = useReactionsContext();
  const [pickerExpanded, setPickerExpanded] = useState(false);
  const [isTodo, setIsTodo] = useState(() => Boolean(getCachedTodoForPost(message.id)));
  useEffect(() => {
    setIsTodo(Boolean(getCachedTodoForPost(message.id)));
    return subscribeTodoCache(() => setIsTodo(Boolean(getCachedTodoForPost(message.id))));
  }, [message.id]);
  const canReact = typeof toggleReaction === 'function';
  const activeNames = (message.reactions ?? []).filter((reaction) => reaction.me).map((reaction) => canonicalEmojiName(reaction.emoji_name));

  const items = useMemo<PostMenuEntry[]>(() => {
    const wire = (entry: PostMenuEntry): PostMenuEntry => {
      if (entry.kind === 'separator') return entry;
      const base = { ...entry, children: entry.children?.map(wire) };
      if (entry.id === 'quote-to-draft' && onQuoteToDraft) {
        return { ...base, onSelect: () => { entry.onSelect?.(); onQuoteToDraft(message); } };
      }
      const action = entry.id === 'thread-pin-toggle' ? (pinned ? 'unpin' : 'pin') : TRIAGE_BY_ID[entry.id];
      if (action && onTriageThread) return { ...base, onSelect: () => onTriageThread(action) };
      if (entry.id === 'thread-answered' && onMarkAnswered) return { ...base, onSelect: onMarkAnswered };
      if (entry.id === 'thread-no-reply' && onMarkNoReply) return { ...base, onSelect: onMarkNoReply };
      return base;
    };
    return buildPostMenuItems({
      message, threadId: threadKey, mmUrl, pinned, isTodo, status: threadStatus, onReload, onNotice, onUndoNotice,
      onReplyToPost, onOpenThread,
      onOpenReactionPicker: canReact ? () => setPickerExpanded(true) : onOpenReactionPicker,
    }).map(wire);
  }, [message, threadKey, mmUrl, pinned, isTodo, threadStatus, onReload, onNotice, onUndoNotice, onReplyToPost, onOpenReactionPicker, onOpenThread, onQuoteToDraft, onTriageThread, onMarkAnswered, onMarkNoReply, canReact]);

  const pick = (name: string) => { void toggleReaction(message.id, name); };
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
      onOpenChange={(open) => { if (!open) setPickerExpanded(false); }}
      headerSlot={canReact ? ({ close }) => (
        <MenuQuickReactions
          activeNames={activeNames}
          pickerExpanded={pickerExpanded}
          onPickerExpandedChange={setPickerExpanded}
          onPick={(name) => {
            pick(name);
            close();
          }}
        />
      ) : undefined}
    />
  );
});
