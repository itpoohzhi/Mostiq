import { Fragment, type MouseEvent, type ReactNode } from 'react';
import type { MentionInteraction } from '../../api/types';
import type { InlineNode } from '../../lib/markdownInline';
import { openSafeExternalDetailed } from '../menu/menuActions';
import { EmojiGlyph } from './EmojiGlyph';
import { MentionChip } from './MentionChip';

export interface InlineNodesProps {
  nodes: readonly InlineNode[];
  interactive?: boolean;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
  linkClassName?: string;
  linkTestId?: string;
  keyPrefix?: string;
}

function handleSafeLinkClick(
  node: Extract<InlineNode, { kind: 'link' }>,
  event: MouseEvent<HTMLAnchorElement>,
  mentionContext?: MentionInteraction,
  onNotice?: (message: string) => void,
) {
  event.preventDefault();
  if (!event.metaKey && !event.ctrlKey) {
    if (node.mmPostId && mentionContext?.onOpenPostLink) {
      mentionContext.onOpenPostLink(node.mmPostId, node.href);
      return;
    }
    if (node.mmChannelSlug && mentionContext?.onOpenChannel) {
      mentionContext.onOpenChannel(node.mmChannelSlug);
      return;
    }
  }
  void openSafeExternalDetailed(node.href).then((res) => {
    if (!res.ok) onNotice?.('Не удалось открыть ссылку безопасно');
  });
}

function renderNode(node: InlineNode, idx: number, props: InlineNodesProps): ReactNode {
  const key = `${props.keyPrefix ?? 'n'}-${idx}`;
  const interactive = props.interactive !== false;
  const linkClass = props.linkClassName ?? 'msg-inline-link';

  switch (node.kind) {
    case 'text':
      return <Fragment key={key}>{node.text}</Fragment>;
    case 'code':
      return <code key={key} className="md-inline-code">{node.text}</code>;
    case 'emoji':
      return <EmojiGlyph key={key} name={node.name} compact={!interactive} />;
    case 'strong':
      return <strong key={key}><InlineNodes {...props} nodes={node.children} keyPrefix={`${key}b`} /></strong>;
    case 'em':
      return <em key={key}><InlineNodes {...props} nodes={node.children} keyPrefix={`${key}i`} /></em>;
    case 'strike':
      return <del key={key}><InlineNodes {...props} nodes={node.children} keyPrefix={`${key}s`} /></del>;
    case 'blocked':
      return (
        <span key={key} className="passport-link-blocked" title="Ссылка заблокирована политикой безопасности">
          {node.text}
        </span>
      );
    case 'link':
      if (!interactive) {
        return <span key={key} className={`${linkClass} md-link--static`}>{node.text}</span>;
      }
      return (
        <a
          key={key}
          href={node.href}
          rel="noopener noreferrer"
          className={linkClass}
          data-testid={props.linkTestId ?? (node.mmPostId ? 'msg-thread-link' : node.mmChannelSlug ? 'msg-channel-link' : 'msg-external-link')}
          onClick={(e) => handleSafeLinkClick(node, e, props.mentionContext, props.onNotice)}
        >
          {node.text}
        </a>
      );
    case 'channel':
      if (!interactive || !props.mentionContext?.onOpenChannel) {
        return <span key={key} className={interactive ? undefined : 'channel-mention-chip channel-mention-chip--static'}>{node.text}</span>;
      }
      return (
        <button
          key={key}
          type="button"
          className="channel-mention-chip"
          data-testid="channel-mention-chip"
          onClick={() => props.mentionContext?.onOpenChannel?.(node.slug)}
        >
          {node.text}
        </button>
      );
    case 'mention':
      if (!interactive || !props.mentionContext) {
        return <span key={key} className={interactive ? undefined : 'mention-chip mention-chip--static'}>{node.text}</span>;
      }
      return (
        <MentionChip
          key={key}
          text={node.text}
          query={node.query}
          matches={node.matches}
          context={props.mentionContext}
          onNotice={props.onNotice}
        />
      );
  }
}

/** Безопасный рендер inline-дерева Markdown (при interactive=false никогда не создаёт <button> и <a>). */
export function InlineNodes(props: InlineNodesProps) {
  return <>{props.nodes.map((node, idx) => renderNode(node, idx, props))}</>;
}
