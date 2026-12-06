// Токенизация Markdown-ссылок [label](url), безопасных URL (/pl/id, /channels/slug), #/~каналов и @упоминаний.
import { tokenizeMentionsWithIndex, type MentionIndex, type MentionToken } from './mentionFormat';
import { isSafeExternalCandidate, tokenizeUrlSegments } from './urlSegments';

export type RichTextToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'blocked'; text: string }
  | { kind: 'link'; text: string; href: string; mmPostId?: string; mmChannelSlug?: string }
  | { kind: 'channel'; text: string; slug: string }
  | Extract<MentionToken, { kind: 'mention' }>;

const INLINE_CODE_SPLIT_RE = /(`[^`\n]+`)/g;
const MD_LINK_OPEN_RE = /\[([^\]\n]{1,500})\]\(/g;
const MAX_LINK_DEST_CHARS = 4096;
const CHANNEL_MENTION_RE = /(^|[\s(])([~#]([a-z0-9][a-z0-9_-]{0,62}[a-z0-9]))(?![\w-])/gi;
const MM_POST_LINK_RE = /\/(?:_redirect\/)?pl\/([a-z0-9]{20,32})(?:$|[/?#])/i;
const MM_CHANNEL_LINK_RE = /\/channels\/([a-z0-9._-]+)(?:$|[/?#])/i;

export function parseMmLinkTarget(href: string): { mmPostId?: string; mmChannelSlug?: string } {
  try {
    const parsed = new URL(href);
    const postM = parsed.pathname.match(MM_POST_LINK_RE);
    if (postM) return { mmPostId: postM[1] };
    const chM = parsed.pathname.match(MM_CHANNEL_LINK_RE);
    if (chM) return { mmChannelSlug: chM[1] };
  } catch { /* ignore */ }
  return {};
}

function tokenizeChannelsAndText(text: string, knownSlugs?: ReadonlySet<string>): RichTextToken[] {
  if (!text) return [];
  const out: RichTextToken[] = [];
  let cursor = 0;
  CHANNEL_MENTION_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CHANNEL_MENTION_RE.exec(text)) !== null) {
    const lead = m[1] || '';
    const fullMention = m[2];
    const slug = m[3];
    const tokenStart = m.index + lead.length;
    const isLikelyChannel = fullMention.startsWith('~') || /[a-z]/i.test(slug) || Boolean(knownSlugs?.has(slug.toLowerCase()));
    if (!isLikelyChannel) continue;
    if (tokenStart > cursor) out.push({ kind: 'text', text: text.slice(cursor, tokenStart) });
    out.push({ kind: 'channel', text: fullMention, slug });
    cursor = tokenStart + fullMention.length;
  }
  if (cursor < text.length) out.push({ kind: 'text', text: text.slice(cursor) });
  return out;
}

function tokenizeMentionsAndChannels(
  text: string,
  mentionIndex: MentionIndex | null,
  knownSlugs?: ReadonlySet<string>,
): RichTextToken[] {
  if (!text) return [];
  if (!mentionIndex) return tokenizeChannelsAndText(text, knownSlugs);
  const out: RichTextToken[] = [];
  for (const seg of tokenizeMentionsWithIndex(text, mentionIndex)) {
    if (seg.kind === 'mention') out.push(seg);
    else out.push(...tokenizeChannelsAndText(seg.text, knownSlugs));
  }
  return out;
}

function tokenizeNonMarkdownChunk(
  text: string,
  mentionIndex: MentionIndex | null,
  knownSlugs?: ReadonlySet<string>,
): RichTextToken[] {
  const out: RichTextToken[] = [];
  for (const seg of tokenizeUrlSegments(text)) {
    if (seg.kind === 'link') out.push({ kind: 'link', text: seg.text, href: seg.href, ...parseMmLinkTarget(seg.href) });
    else if (seg.kind === 'blocked') out.push({ kind: 'blocked', text: seg.text });
    else out.push(...tokenizeMentionsAndChannels(seg.text, mentionIndex, knownSlugs));
  }
  return out;
}

// Destination до парной ")" (вложенные скобки, пробелы и [] допускаются).
function scanLinkDest(src: string, from: number): number {
  let depth = 1;
  const limit = Math.min(src.length, from + MAX_LINK_DEST_CHARS);
  for (let j = from; j < limit; j += 1) {
    if (src[j] === '\n') return -1;
    if (src[j] === '(') depth += 1;
    else if (src[j] === ')' && (depth -= 1) === 0) return j;
  }
  return -1;
}

// Пробелы и [] → %20/%5B/%5D в path/query (authority не трогаем: `[::1]`).
function encodeLinkDest(dest: string): string {
  const raw = dest.trim();
  const auth = /^https?:\/\/[^/?#]*/i.exec(raw)?.[0] ?? '';
  const rest = raw.slice(auth.length).replace(/\s/g, '%20').replace(/\[/g, '%5B').replace(/\]/g, '%5D');
  return auth + rest;
}

function tokenizePlainOutsideCode(
  chunk: string,
  mentionIndex: MentionIndex | null,
  knownSlugs?: ReadonlySet<string>,
): RichTextToken[] {
  if (!chunk) return [];
  const out: RichTextToken[] = [];
  const re = new RegExp(MD_LINK_OPEN_RE.source, 'g');
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(chunk)) !== null) {
    const destStart = m.index + m[0].length;
    const close = scanLinkDest(chunk, destStart);
    if (close < 0) { re.lastIndex = m.index + 1; continue; }
    if (m.index > cursor) out.push(...tokenizeNonMarkdownChunk(chunk.slice(cursor, m.index), mentionIndex, knownSlugs));
    const label = m[1];
    const rawUrl = chunk.slice(destStart, close);
    const safeHref = isSafeExternalCandidate(encodeLinkDest(rawUrl));
    if (safeHref) out.push({ kind: 'link', text: label, href: safeHref, ...parseMmLinkTarget(safeHref) });
    else if (/^[a-z][a-z0-9+.-]*:/i.test(rawUrl.trim())) out.push({ kind: 'blocked', text: label });
    else out.push({ kind: 'text', text: chunk.slice(m.index, close + 1) });
    cursor = close + 1;
    re.lastIndex = cursor;
  }
  if (cursor < chunk.length) out.push(...tokenizeNonMarkdownChunk(chunk.slice(cursor), mentionIndex, knownSlugs));
  return out;
}

export function tokenizeRichMessage(
  text: string,
  mentionIndex: MentionIndex | null = null,
  knownSlugs?: ReadonlySet<string>,
): RichTextToken[] {
  if (!text) return [];
  const parts = text.split(INLINE_CODE_SPLIT_RE);
  const out: RichTextToken[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      out.push({ kind: 'code', text: part });
    } else {
      out.push(...tokenizePlainOutsideCode(part, mentionIndex, knownSlugs));
    }
  }
  return out;
}
