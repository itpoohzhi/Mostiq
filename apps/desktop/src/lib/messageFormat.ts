export type MessageSegmentKind = 'text' | 'code' | 'json';

export interface MessageSegment {
  kind: MessageSegmentKind;
  lang?: string;
  text: string;
}

const LANG_TAG_RE = /^[a-zA-Z0-9_.+-]{1,32}$/;

function trimEdgeNewlines(value: string): string {
  return value.replace(/^\n+|\n+$/g, '');
}

function tryParseStandaloneJson(raw: string): string | null {
  const trimmed = raw.trim();
  const isObj = trimmed.startsWith('{') && trimmed.endsWith('}');
  const isArr = trimmed.startsWith('[') && trimmed.endsWith(']');
  if (!isObj && !isArr) return null;
  try {
    const formatted = JSON.stringify(JSON.parse(trimmed), null, 2);
    return typeof formatted === 'string' ? formatted : null;
  } catch {
    return null;
  }
}

function pushTextOrJson(segments: MessageSegment[], raw: string): void {
  const formattedJson = tryParseStandaloneJson(raw);
  if (formattedJson !== null) {
    segments.push({ kind: 'json', text: formattedJson });
    return;
  }
  if (raw.length > 0) {
    segments.push({ kind: 'text', text: raw });
  }
}

function parseCodeBody(rawBetweenFences: string): { lang?: string; text: string } {
  const nlIndex = rawBetweenFences.indexOf('\n');
  if (nlIndex !== -1) {
    const firstLine = rawBetweenFences.slice(0, nlIndex).trim();
    if (firstLine === '' || LANG_TAG_RE.test(firstLine)) {
      const rest = rawBetweenFences.slice(nlIndex + 1);
      const text = rest.endsWith('\n') ? rest.slice(0, -1) : rest;
      return firstLine ? { lang: firstLine, text } : { text };
    }
  }
  const text = rawBetweenFences.endsWith('\n') ? rawBetweenFences.slice(0, -1) : rawBetweenFences;
  return { text };
}

const SINGLE_FENCE_RE = /(?:^|\n)[ \t]*`[ \t]*\n([\s\S]*?)\n[ \t]*`[ \t]*(?=\n|$)/g;

function findNextFence(text: string, cursor: number): {
  kind: 'triple' | 'single';
  start: number;
  bodyStart: number;
  bodyEnd: number;
  nextCursor: number;
} | null {
  const triOpen = text.indexOf('```', cursor);
  const triClose = triOpen !== -1 ? text.indexOf('```', triOpen + 3) : -1;

  SINGLE_FENCE_RE.lastIndex = cursor;
  const sMatch = SINGLE_FENCE_RE.exec(text);
  const sStart = sMatch ? (text[sMatch.index] === '\n' ? sMatch.index + 1 : sMatch.index) : -1;

  const hasTriple = triOpen !== -1 && triClose !== -1;
  if (hasTriple && (!sMatch || triOpen <= sStart)) {
    return { kind: 'triple', start: triOpen, bodyStart: triOpen + 3, bodyEnd: triClose, nextCursor: triClose + 3 };
  }
  if (sMatch) {
    const inner = sMatch[1];
    return {
      kind: 'single',
      start: sStart,
      bodyStart: -1,
      bodyEnd: -1,
      nextCursor: sMatch.index + sMatch[0].length,
      ...(inner !== undefined ? { singleText: inner.trim() } : {}),
    } as ReturnType<typeof findNextFence> & { singleText?: string };
  }
  return null;
}

/**
 * Splits message text strictly as strings into text, fenced code, and standalone JSON segments.
 * Supports triple backticks (```) and techsupp single-backtick multiline blocks (`\n...\n`).
 */
export function parseMessageSegments(text: string): MessageSegment[] {
  const normalized = (typeof text === 'string' ? text : '').replace(/\r\n?/g, '\n');
  if (normalized.length === 0) {
    return [{ kind: 'text', text: '' }];
  }

  const segments: MessageSegment[] = [];
  let cursor = 0;

  while (cursor < normalized.length) {
    const fence = findNextFence(normalized, cursor) as (ReturnType<typeof findNextFence> & { singleText?: string }) | null;
    if (!fence) break;

    const before = trimEdgeNewlines(normalized.slice(cursor, fence.start));
    if (before.trim().length > 0) {
      pushTextOrJson(segments, before);
    }

    if (fence.kind === 'triple') {
      const code = parseCodeBody(normalized.slice(fence.bodyStart, fence.bodyEnd));
      segments.push({ kind: 'code', ...(code.lang ? { lang: code.lang } : {}), text: code.text });
    } else {
      segments.push({ kind: 'code', text: fence.singleText ?? '' });
    }
    cursor = fence.nextCursor;
  }

  const tail = segments.length > 0 ? trimEdgeNewlines(normalized.slice(cursor)) : normalized;
  if (segments.length === 0 || tail.trim().length > 0) {
    pushTextOrJson(segments, tail);
  }

  return segments.length > 0 ? segments : [{ kind: 'text', text: '' }];
}
