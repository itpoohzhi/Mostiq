const GREETING_RE = /^(?:всем\s+привет|привет|здравствуйте|добрый\s+(?:день|вечер)|доброе\s+утро|коллеги)(?:\s*[,!.:;—–-]+\s*|\s+(?=[А-ЯЁA-Z][а-яёa-z]+\s*[,!.:;—–-]))/iu;
const VOCATIVE_RE = /^(?:[Кк]оллеги|[Лл][еёЁ]ха|[А-ЯЁA-Z][а-яёa-z]+)\s*[,!.:;—–-]+\s*/u;

export interface ClampResult { text: string; full: string; truncated: boolean }
export interface ThreadSubjectResult { subject: string; full: string; truncated: boolean }
export interface ThreadSubjectOptions {
  maxLen?: number;
  minRemaining?: number;
  fallback?: string;
}

function collapseSpaces(text: unknown): string {
  return String(text ?? '').replace(/\s+/gu, ' ').trim();
}

function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

export function stripLeadingGreeting(text: unknown, minRemaining = 12): string {
  const normalized = collapseSpaces(text);
  const greeting = normalized.match(GREETING_RE);
  if (!greeting) return normalized;

  let remainder = normalized.slice(greeting[0].length);
  const vocative = remainder.match(VOCATIVE_RE);
  if (vocative) remainder = remainder.slice(vocative[0].length);
  remainder = remainder.trim();

  return remainder.length >= minRemaining ? capitalize(remainder) : normalized;
}

export function clampSubject(text: unknown, maxLen = 64): ClampResult {
  const full = collapseSpaces(text)
    .replace(/\s*(?:(?:\.{3,}|…)\s*)+$/u, '')
    .trimEnd();
  const limit = Math.max(0, Math.floor(maxLen));
  if (!full || full.length <= limit) return { text: full, full, truncated: false };
  if (limit <= 1) return { text: limit === 1 ? '…' : '', full, truncated: true };

  let cut = full.slice(0, limit - 1);
  const next = full.slice(limit - 1, limit);
  const midWord = !/\s$/u.test(cut) && !/^\s/u.test(next);
  if (midWord) {
    const boundary = cut.lastIndexOf(' ');
    if (boundary > 0) cut = cut.slice(0, boundary);
  }
  cut = cut.trim().replace(/[.…\s]+$/u, '');
  return { text: `${cut}…`, full, truncated: true };
}

export function normalizeThreadSubject(
  raw: unknown,
  { maxLen = 64, minRemaining = 12, fallback = '' }: ThreadSubjectOptions = {},
): ThreadSubjectResult {
  const source = collapseSpaces(raw);
  if (!source || /^[a-z0-9]{26}$/.test(source) || /^(?:(?:u_[a-z0-9]+)|(?:[a-z0-9-]{3,}))__(?:(?:u_[a-z0-9]+)|(?:[a-z0-9-]{3,}))$/.test(source)) {
    return { subject: fallback, full: '', truncated: false };
  }

  const stripped = stripLeadingGreeting(source, minRemaining);
  const clamped = clampSubject(stripped, maxLen);
  return {
    subject: clamped.text || fallback,
    full: clamped.full,
    truncated: clamped.truncated,
  };
}

export function formatThreadSubject(raw: unknown, opts?: ThreadSubjectOptions): string {
  return normalizeThreadSubject(raw, opts).subject;
}
