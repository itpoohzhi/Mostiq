// AD-005 (REQ-05): чистый Unicode-парсер @упоминаний для сегментов kind === 'text'.
// Только строковые операции и локальный DirectoryUser: 0 сетевых вызовов, 0 HTML,
// 0 мутаций входных данных. Ненайденные упоминания остаются обычным текстом.
import type { DirectoryUser } from '../api/types';

/** Токен: plain-фрагмент либо @упоминание с детерминированным списком кандидатов. */
export type MentionToken =
  | { kind: 'text'; text: string }
  // text — с '@'; query — без '@' (для fallback /users/resolve); matches — омонимы (username/id ASC);
  // exact — точный username (уникален в MM).
  | { kind: 'mention'; text: string; query: string; matches: DirectoryUser[]; exact: boolean };

export interface MentionIndex {
  usernames: Map<string, DirectoryUser>; // username (case-fold) -> пользователь
  names: Map<string, DirectoryUser[]>; // display/full/nickname (case-fold) -> омонимы
}

const WORD_RE = /[\p{L}\p{N}_]/u;
const NAME_CHAR_RE = /[\p{L}\p{N}_.\-]/u;
const SPACE_RE = /[ \t]/;

export const foldMentionKey = (value: string): string => value.trim().toLocaleLowerCase('ru-RU');

function addNameKey(names: Map<string, DirectoryUser[]>, key: string, user: DirectoryUser): void {
  const folded = foldMentionKey(key);
  if (!folded) return;
  const bucket = names.get(folded);
  if (bucket) {
    if (!bucket.some((item) => item.id === user.id)) bucket.push(user);
  } else {
    names.set(folded, [user]);
  }
}

function compareUsers(a: DirectoryUser, b: DirectoryUser): number {
  return a.username < b.username ? -1 : a.username > b.username ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Строит case-fold индекс локального справочника (username + display/full/nickname). */
export function buildMentionIndex(users: readonly DirectoryUser[]): MentionIndex {
  const usernames = new Map<string, DirectoryUser>();
  const names = new Map<string, DirectoryUser[]>();
  for (const user of users) {
    if (user.username) usernames.set(foldMentionKey(user.username), user);
    if (user.display_name) addNameKey(names, user.display_name, user);
    const full = `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim();
    if (full) addNameKey(names, full, user);
    if (user.nickname) addNameKey(names, user.nickname, user);
  }
  for (const bucket of names.values()) bucket.sort(compareUsers);
  return { usernames, names };
}

function scanNameToken(text: string, start: number): number {
  let end = start;
  let spaces = 0;
  while (end < text.length) {
    const ch = text[end];
    if (NAME_CHAR_RE.test(ch)) { end += 1; continue; }
    // До двух внутренних пробелов для многословных «@Имя Фамилия [Отчество]».
    if (SPACE_RE.test(ch) && spaces < 2 && end > start && NAME_CHAR_RE.test(text[end + 1] ?? '')) {
      spaces += 1;
      end += 1;
      continue;
    }
    break;
  }
  while (end > start && !/[\p{L}\p{N}]/u.test(text[end - 1])) end -= 1;
  return end;
}

function wordEndsDesc(text: string, start: number, hardEnd: number): number[] {
  const ends = [hardEnd];
  for (let i = hardEnd - 1; i > start; i -= 1) {
    if (SPACE_RE.test(text[i])) ends.push(i);
  }
  return ends;
}

function pickNameMatches(text: string, start: number, index: MentionIndex): { end: number; matches: DirectoryUser[] } | null {
  const hardEnd = scanNameToken(text, start);
  if (hardEnd <= start) return null;
  for (const end of wordEndsDesc(text, start, hardEnd)) {
    const matches = index.names.get(foldMentionKey(text.slice(start, end)));
    if (matches && matches.length > 0) return { end, matches };
  }
  return null;
}

function matchAt(text: string, at: number, index: MentionIndex): MentionToken | null {
  const start = at + 1;
  const hardEnd = scanNameToken(text, start);
  if (hardEnd <= start) return null;
  // Приоритет (а): точное совпадение username по префиксу первого слова.
  const firstEnd = wordEndsDesc(text, start, hardEnd).at(-1) ?? hardEnd;
  for (let end = firstEnd; end > start; end -= 1) {
    const user = index.usernames.get(foldMentionKey(text.slice(start, end)));
    if (user) return { kind: 'mention', text: text.slice(at, end), query: text.slice(start, end), matches: [user], exact: true };
  }
  // Приоритет (б): display_name / first+last / nickname — все омонимы.
  const byName = pickNameMatches(text, start, index);
  if (!byName) return null;
  const query = text.slice(start, byName.end);
  return { kind: 'mention', text: `@${query}`, query, matches: byName.matches, exact: false };
}

function pushPlainText(tokens: MentionToken[], text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.kind === 'text') last.text += text;
  else tokens.push({ kind: 'text', text });
}

/**
 * Разбивает plain-текст на токены. '@' учитывается только на границе слова
 * (начало строки или не-словесный символ перед '@'), поэтому email не ломается.
 * Вызывать только для сегментов kind === 'text' (не code/json).
 */
export function tokenizeMentions(text: string, users: readonly DirectoryUser[]): MentionToken[] {
  return tokenizeMentionsWithIndex(text, buildMentionIndex(users));
}

/** Вариант с переиспользуемым индексом (мемоизация в useUsersDirectory/фидах). */
export function tokenizeMentionsWithIndex(text: string, index: MentionIndex): MentionToken[] {
  const source = typeof text === 'string' ? text : '';
  const tokens: MentionToken[] = [];
  let cursor = 0;
  for (let at = 0; at < source.length; at += 1) {
    if (source[at] === '`') {
      const nl = source.indexOf('\n', at + 1);
      const close = source.indexOf('`', at + 1);
      if (close > at && (nl === -1 || close < nl)) { at = close; continue; }
    }
    if (source[at] !== '@') continue;
    if (at > 0 && WORD_RE.test(source[at - 1])) continue;
    const token = matchAt(source, at, index);
    if (!token) continue;
    pushPlainText(tokens, source.slice(cursor, at));
    tokens.push(token);
    cursor = at + token.text.length;
    at = cursor - 1;
  }
  pushPlainText(tokens, source.slice(cursor));
  return tokens;
}
