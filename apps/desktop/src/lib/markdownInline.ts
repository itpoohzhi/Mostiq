// Безопасный парсер inline Markdown (**strong**, *em*, ~~del~~, `code`, :emoji:, ссылки, @упоминания, #каналы).
import type { MentionIndex } from './mentionFormat';
import { tokenizeRichMessage, type RichTextToken } from './messageRichTokens';

export type InlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'blocked'; text: string }
  | { kind: 'emoji'; name: string; raw: string }
  | { kind: 'link'; text: string; href: string; mmPostId?: string; mmChannelSlug?: string }
  | { kind: 'channel'; text: string; slug: string }
  | Extract<RichTextToken, { kind: 'mention' }>
  | { kind: 'strong'; children: InlineNode[] }
  | { kind: 'em'; children: InlineNode[] }
  | { kind: 'strike'; children: InlineNode[] };

const MAX_DEPTH = 4;
const MAX_NODES = 4000;
const EMOJI_RE = /:([a-z0-9][a-z0-9_+-]{0,62}[a-z0-9]):/gi;
const DELIM_RE = /(\*\*[^*\n]+?\*\*|~~[^~\n]+?~~|\*[^*\s][^*\n]*?\*|(?:^|[\s([{"'«])_([^_\s][^_\n]*?[^\s_])_(?=$|[\s.,!?;:)\]}"'»])|(?:^|[\s([{"'«])_([^_\s])_(?=$|[\s.,!?;:)\]}"'»]))/g;

function splitEmojiNodes(text: string): InlineNode[] {
  if (!text.includes(':')) return text ? [{ kind: 'text', text }] : [];
  const out: InlineNode[] = [];
  let cursor = 0;
  for (const m of text.matchAll(new RegExp(EMOJI_RE.source, 'gi'))) {
    const idx = m.index ?? 0;
    if (idx > cursor) out.push({ kind: 'text', text: text.slice(cursor, idx) });
    out.push({ kind: 'emoji', name: m[1], raw: m[0] });
    cursor = idx + m[0].length;
  }
  if (cursor < text.length) out.push({ kind: 'text', text: text.slice(cursor) });
  return out;
}

function parseEmphasis(text: string, depth: number, budget: { count: number }): InlineNode[] {
  if (!text) return [];
  if (depth >= MAX_DEPTH || budget.count >= MAX_NODES) {
    return [{ kind: 'text', text }];
  }
  const out: InlineNode[] = [];
  let cursor = 0;
  const re = new RegExp(DELIM_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (budget.count >= MAX_NODES) break;
    const raw = m[0];
    let lead = '';
    let kind: 'strong' | 'em' | 'strike' = 'em';
    let inner = '';
    if (raw.startsWith('**') && raw.endsWith('**')) {
      kind = 'strong';
      inner = raw.slice(2, -2);
    } else if (raw.startsWith('~~') && raw.endsWith('~~')) {
      kind = 'strike';
      inner = raw.slice(2, -2);
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      kind = 'em';
      inner = raw.slice(1, -1);
    } else {
      const idx = raw.indexOf('_');
      lead = idx > 0 ? raw.slice(0, idx) : '';
      inner = (m[2] ?? m[3] ?? '');
      kind = 'em';
    }
    const start = m.index;
    if (start > cursor || lead) {
      const plain = `${text.slice(cursor, start)}${lead}`;
      for (const n of splitEmojiNodes(plain)) {
        out.push(n);
        budget.count += 1;
      }
    }
    budget.count += 1;
    out.push({ kind, children: parseEmphasis(inner, depth + 1, budget) });
    cursor = start + raw.length;
  }
  if (cursor < text.length) {
    for (const n of splitEmojiNodes(text.slice(cursor))) {
      out.push(n);
      budget.count += 1;
    }
  }
  return out;
}

function mapRichToken(tok: RichTextToken, budget: { count: number }): InlineNode[] {
  if (tok.kind === 'code') {
    const inner = tok.text.startsWith('`') && tok.text.endsWith('`') && tok.text.length >= 2
      ? tok.text.slice(1, -1)
      : tok.text;
    const clean = inner.trim();
    budget.count += 1;
    return [{ kind: 'code', text: clean || inner }];
  }
  if (tok.kind === 'text') {
    return parseEmphasis(tok.text, 0, budget);
  }
  budget.count += 1;
  return [tok as InlineNode];
}

export function parseInlineMarkdown(
  rawText: string,
  mentionIndex: MentionIndex | null = null,
  knownChannelSlugs?: ReadonlySet<string>,
): InlineNode[] {
  const input = typeof rawText === 'string' ? rawText : '';
  if (!input) return [];
  if (input.length > 64 * 1024) return [{ kind: 'text', text: input }];
  const tokens = tokenizeRichMessage(input, mentionIndex, knownChannelSlugs);
  const budget = { count: 0 };
  const out: InlineNode[] = [];
  for (const tok of tokens) {
    out.push(...mapRichToken(tok, budget));
  }
  return out;
}
