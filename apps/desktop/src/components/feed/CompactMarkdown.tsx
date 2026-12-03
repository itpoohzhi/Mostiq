import { memo, useMemo } from 'react';
import type { MentionInteraction } from '../../api/types';
import { parseCompactMarkdown } from '../../lib/markdownCompact';
import { InlineNodes } from './InlineNodes';

export interface CompactMarkdownProps {
  text: string;
  interactive?: boolean;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
  linkClassName?: string;
  linkTestId?: string;
}

/** Однострочный безопасный рендер Markdown + :emoji: для заголовков, карточек и цитат. */
export const CompactMarkdown = memo(function CompactMarkdown({
  text,
  interactive = false,
  mentionContext,
  onNotice,
  linkClassName,
  linkTestId,
}: CompactMarkdownProps) {
  const nodes = useMemo(() => parseCompactMarkdown(text, null), [text]);
  if (nodes.length === 0) return null;
  return (
    <InlineNodes
      nodes={nodes}
      interactive={interactive}
      mentionContext={mentionContext}
      onNotice={onNotice}
      linkClassName={linkClassName}
      linkTestId={linkTestId}
      keyPrefix="cmp"
    />
  );
});
