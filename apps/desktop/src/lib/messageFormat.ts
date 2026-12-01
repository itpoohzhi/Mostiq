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

/**
 * Splits message text strictly as strings into text, fenced code, and standalone JSON segments.
 * Never evaluates HTML or Markdown; unclosed triple backticks fall back to plain text.
 */
export function parseMessageSegments(text: string): MessageSegment[] {
  const normalized = (typeof text === 'string' ? text : '').replace(/\r\n?/g, '\n');
  if (normalized.length === 0) {
    return [{ kind: 'text', text: '' }];
  }

  const segments: MessageSegment[] = [];
  let cursor = 0;

  while (cursor < normalized.length) {
    const openIdx = normalized.indexOf('```', cursor);
    if (openIdx === -1) break;

    const closeIdx = normalized.indexOf('```', openIdx + 3);
    if (closeIdx === -1) break;

    const before = trimEdgeNewlines(normalized.slice(cursor, openIdx));
    if (before.trim().length > 0) {
      pushTextOrJson(segments, before);
    }

    const code = parseCodeBody(normalized.slice(openIdx + 3, closeIdx));
    segments.push({ kind: 'code', ...(code.lang ? { lang: code.lang } : {}), text: code.text });
    cursor = closeIdx + 3;
  }

  const tail = segments.length > 0 ? trimEdgeNewlines(normalized.slice(cursor)) : normalized;
  if (segments.length === 0 || tail.trim().length > 0) {
    pushTextOrJson(segments, tail);
  }

  return segments.length > 0 ? segments : [{ kind: 'text', text: '' }];
}
