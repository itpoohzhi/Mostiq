// Безопасный блочный парсер Markdown (заголовки #, списки -/1., цитаты >, абзацы) поверх сегментов.
import type { MentionIndex } from './mentionFormat';
import { parseInlineMarkdown, type InlineNode } from './markdownInline';

export type MarkdownBlock =
  | { kind: 'heading'; level: number; nodes: InlineNode[] }
  | { kind: 'quote'; lines: InlineNode[][] }
  | { kind: 'list'; ordered: boolean; items: InlineNode[][] }
  | { kind: 'paragraph'; nodes: InlineNode[] };

const MAX_MARKDOWN_INPUT_CHARS = 64 * 1024;
const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const UL_RE = /^[-*+]\s+(.+)$/;
const OL_RE = /^\d+[.)]\s+(.+)$/;

export function parseMarkdownBlocks(
  text: string,
  mentionIndex: MentionIndex | null = null,
  knownChannelSlugs?: ReadonlySet<string>,
): MarkdownBlock[] {
  const normalized = (typeof text === 'string' ? text : '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];
  if (normalized.length > MAX_MARKDOWN_INPUT_CHARS) {
    return [{ kind: 'paragraph', nodes: [{ kind: 'text', text: normalized }] }];
  }
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  const parseLine = (line: string) => parseInlineMarkdown(line, mentionIndex, knownChannelSlugs);

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const hMatch = HEADING_RE.exec(line);
    if (hMatch) {
      blocks.push({ kind: 'heading', level: hMatch[1].length, nodes: parseLine(hMatch[2]) });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const qLines: InlineNode[][] = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        const qm = QUOTE_RE.exec(lines[i]);
        qLines.push(parseLine(qm ? qm[1] : ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', lines: qLines });
      continue;
    }

    if (UL_RE.test(line) || OL_RE.test(line)) {
      const ordered = OL_RE.test(line);
      const re = ordered ? OL_RE : UL_RE;
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const lm = re.exec(lines[i]);
        if (!lm) break;
        items.push(parseLine(lm[1]));
        i += 1;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !HEADING_RE.test(lines[i])
      && !QUOTE_RE.test(lines[i])
      && !UL_RE.test(lines[i])
      && !OL_RE.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', nodes: parseLine(paraLines.join('\n')) });
  }
  return blocks;
}

function stripTripleBacktickFences(text: string): string {
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const open = text.indexOf('```', pos);
    if (open === -1) {
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, open);
    const closeAfter = open + 3;
    const close = text.indexOf('```', closeAfter);
    if (close === -1) {
      out += text.slice(open);
      break;
    }
    let bodyStart = closeAfter;
    for (let i = closeAfter; i < close; i += 1) {
      if (text.charCodeAt(i) === 10) {
        bodyStart = i + 1;
        break;
      }
    }
    out += ` ${text.slice(bodyStart, close)} `;
    pos = close + 3;
  }
  return out;
}

export function stripMarkdownBlocksToInlineText(rawText: string): string {
  const raw = typeof rawText === 'string' ? rawText : '';
  const capped = raw.length > MAX_MARKDOWN_INPUT_CHARS ? raw.slice(0, MAX_MARKDOWN_INPUT_CHARS) : raw;
  const s = capped.replace(/\r\n?/g, '\n');
  if (!s) return '';
  return stripTripleBacktickFences(s)
    .split('\n')
    .map((line) => line.replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '').trim())
    .filter((line) => line !== '`')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}
