import { displayAuthorLabel } from '../../lib/displayLabel';
import type { FeedGroupPosition } from '../../lib/feedGrouping';
import type { SelfState } from '../../lib/isSelf';

export interface MessageIdentView {
  label: string;
  isContinuation: boolean;
  showSelfPill: boolean;
}

/** Resolves single-line message header identity without empty continuation rows. */
export function resolveMessageIdent(
  author: string,
  self: SelfState,
  groupPosition: FeedGroupPosition,
): MessageIdentView {
  const isContinuation = groupPosition === 'middle' || groupPosition === 'last';
  const cleanAuthor = displayAuthorLabel(author);
  if (self === true) {
    return {
      label: isContinuation ? 'Вы' : cleanAuthor,
      isContinuation,
      showSelfPill: !isContinuation,
    };
  }
  return {
    label: cleanAuthor || 'Участник',
    isContinuation,
    showSelfPill: false,
  };
}
