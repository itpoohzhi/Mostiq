import { useMemo } from 'react';
import type { MentionInteraction } from '../api/types';
import { parseInlineMarkdown } from '../lib/markdownInline';
import { InlineNodes } from './feed/InlineNodes';

interface Props {
  text: string;
  onNotice?: (message: string) => void;
  mentionContext?: MentionInteraction;
}

export default function PassportLinksText({ text, onNotice, mentionContext }: Props) {
  const nodes = useMemo(() => parseInlineMarkdown(text, null), [text]);
  if (nodes.length === 0) return null;
  return (
    <InlineNodes
      nodes={nodes}
      interactive
      mentionContext={mentionContext}
      onNotice={onNotice}
      linkClassName="passport-link"
      linkTestId="passport-external-link"
      keyPrefix="pp"
    />
  );
}
