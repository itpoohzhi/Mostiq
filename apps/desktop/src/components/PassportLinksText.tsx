import { useMemo, type MouseEvent, type ReactNode } from 'react';
import type { MentionInteraction } from '../api/types';
import { parseInlineMarkdown, type InlineNode } from '../lib/markdownInline';
import { MM_PERMALINK_RE, PASSPORT_PERMALINK_LABEL } from '../lib/passportText';
import { InlineNodes } from './feed/InlineNodes';
import { openSafeExternalDetailed } from './menu/menuActions';

interface Props {
  text: string;
  interactive?: boolean;
  onNotice?: (message: string) => void;
  mentionContext?: MentionInteraction;
}

type LinkNode = Extract<InlineNode, { kind: 'link' }>;

const CHIP_STYLE = { color: 'var(--text-link)', whiteSpace: 'nowrap' } as const;

function isPermalinkChip(node: InlineNode): node is LinkNode {
  return node.kind === 'link' && (node.text === PASSPORT_PERMALINK_LABEL || MM_PERMALINK_RE.test(node.href));
}

function PermalinkChip({ node, onNotice, mentionContext }: { node: LinkNode } & Omit<Props, 'text'>) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    if (!event.metaKey && !event.ctrlKey && node.mmPostId && mentionContext?.onOpenPostLink) {
      mentionContext.onOpenPostLink(node.mmPostId, node.href);
      return;
    }
    void openSafeExternalDetailed(node.href).then((res) => {
      if (!res.ok) onNotice?.('Не удалось открыть ссылку безопасно');
    });
  };
  return (
    <a
      href={node.href}
      title={node.href}
      rel="noopener noreferrer"
      className="passport-link passport-link--chip"
      data-testid="passport-permalink-chip"
      style={CHIP_STYLE}
      onClick={open}
    >
      {PASSPORT_PERMALINK_LABEL}
    </a>
  );
}

export default function PassportLinksText({ text, interactive = true, onNotice, mentionContext }: Props) {
  const nodes = useMemo(() => parseInlineMarkdown(text, null), [text]);
  if (nodes.length === 0) return null;
  const parts: ReactNode[] = [];
  let run: InlineNode[] = [];
  const flush = (key: string) => {
    if (run.length === 0) return;
    parts.push(
      <InlineNodes
        key={key}
        nodes={run}
        interactive={interactive}
        mentionContext={mentionContext}
        onNotice={onNotice}
        linkClassName="passport-link"
        linkTestId="passport-external-link"
        keyPrefix={key}
      />,
    );
    run = [];
  };
  nodes.forEach((node, idx) => {
    if (!interactive || !isPermalinkChip(node)) {
      run.push(node);
      return;
    }
    flush(`pp${idx}r`);
    parts.push(<PermalinkChip key={`pp${idx}c`} node={node} onNotice={onNotice} mentionContext={mentionContext} />);
  });
  flush('pp-end');
  return <>{parts}</>;
}
