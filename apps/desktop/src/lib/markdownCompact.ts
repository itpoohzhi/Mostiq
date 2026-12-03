// Компактный inline Markdown парсер для карточек тредов/топиков, шапки и цитат (REQ-01).
import type { MentionIndex } from './mentionFormat';
import { stripMarkdownBlocksToInlineText } from './markdownBlocks';
import { parseInlineMarkdown, type InlineNode } from './markdownInline';

export function parseCompactMarkdown(
  rawText: string,
  mentionIndex: MentionIndex | null = null,
  knownChannelSlugs?: ReadonlySet<string>,
): InlineNode[] {
  const inlineText = stripMarkdownBlocksToInlineText(rawText);
  if (!inlineText) return [];
  return parseInlineMarkdown(inlineText, mentionIndex, knownChannelSlugs);
}
