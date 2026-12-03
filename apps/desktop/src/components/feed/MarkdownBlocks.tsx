import { Fragment, memo, useMemo } from 'react';
import type { MentionInteraction } from '../../api/types';
import type { MentionIndex } from '../../lib/mentionFormat';
import { parseMarkdownBlocks } from '../../lib/markdownBlocks';
import { InlineNodes } from './InlineNodes';

export interface MarkdownBlocksProps {
  text: string;
  textClassName: string;
  mentionIndex: MentionIndex | null;
  knownSlugs?: ReadonlySet<string>;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

/** Рендерит блочные конструкции Markdown (# заголовки, > цитаты, -/1. списки, абзацы). */
export const MarkdownBlocks = memo(function MarkdownBlocks({
  text,
  textClassName,
  mentionIndex,
  knownSlugs,
  mentionContext,
  onNotice,
}: MarkdownBlocksProps) {
  const blocks = useMemo(
    () => parseMarkdownBlocks(text, mentionIndex, knownSlugs),
    [text, mentionIndex, knownSlugs],
  );
  if (blocks.length === 0) {
    return <p className={textClassName}>{text}</p>;
  }
  return (
    <>
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        if (block.kind === 'heading') {
          const levelCls = `md-heading md-heading--${Math.min(3, block.level)}`;
          return (
            <h4 key={key} className={levelCls} role="heading" aria-level={Math.min(6, block.level)}>
              <InlineNodes nodes={block.nodes} mentionContext={mentionContext} onNotice={onNotice} keyPrefix={key} />
            </h4>
          );
        }
        if (block.kind === 'quote') {
          return (
            <blockquote key={key} className="md-quote">
              {block.lines.map((lineNodes, li) => (
                <p key={`${key}-q-${li}`} className={textClassName}>
                  <InlineNodes nodes={lineNodes} mentionContext={mentionContext} onNotice={onNotice} keyPrefix={`${key}q${li}`} />
                </p>
              ))}
            </blockquote>
          );
        }
        if (block.kind === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag key={key} className="md-list">
              {block.items.map((itemNodes, li) => (
                <li key={`${key}-l-${li}`}>
                  <InlineNodes nodes={itemNodes} mentionContext={mentionContext} onNotice={onNotice} keyPrefix={`${key}l${li}`} />
                </li>
              ))}
            </ListTag>
          );
        }
        return (
          <Fragment key={key}>
            <p className={textClassName}>
              <InlineNodes nodes={block.nodes} mentionContext={mentionContext} onNotice={onNotice} keyPrefix={key} />
            </p>
          </Fragment>
        );
      })}
    </>
  );
});
