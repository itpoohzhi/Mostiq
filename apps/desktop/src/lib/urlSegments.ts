// Чистый разбор текста в безопасные URL-сегменты без инъекции HTML.

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isSafeExternalCandidate(raw: string): string | null {
  const value = String(raw || '').trim().replace(/\s+/g, '%20');
  if (!value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) return null;
    if (url.protocol === 'https:') return url.href;
    if (url.protocol === 'http:') {
      const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (LOOPBACK_HOSTS.has(host)) return url.href;
    }
    return null;
  } catch {
    return null;
  }
}

export type UrlSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'blocked'; text: string };

export function tokenizeUrlSegments(input: string): UrlSegment[] {
  const src = String(input ?? '');
  if (!src) return [];
  const re = /https?:\/\/[^\s<>"'`]+/gi;
  const out: UrlSegment[] = [];
  let last = 0;

  for (const match of src.matchAll(re)) {
    const start = match.index ?? 0;
    if (start > last) out.push({ kind: 'text', text: src.slice(last, start) });

    let rawUrl = match[0];
    let trail = '';
    while (rawUrl.length > 0) {
      const ch = rawUrl[rawUrl.length - 1];
      if ('.,;:!?]}'.includes(ch)) {
        trail = ch + trail;
        rawUrl = rawUrl.slice(0, -1);
      } else if (ch === ')') {
        const opens = (rawUrl.match(/\(/g) || []).length;
        const closes = (rawUrl.match(/\)/g) || []).length;
        if (closes > opens) {
          trail = ch + trail;
          rawUrl = rawUrl.slice(0, -1);
        } else {
          break;
        }
      } else {
        break;
      }
    }

    const safeHref = isSafeExternalCandidate(rawUrl);
    if (safeHref) out.push({ kind: 'link', text: rawUrl, href: safeHref });
    else out.push({ kind: 'blocked', text: rawUrl });

    if (trail) out.push({ kind: 'text', text: trail });
    last = start + match[0].length;
  }

  if (last < src.length) out.push({ kind: 'text', text: src.slice(last) });
  return out;
}
