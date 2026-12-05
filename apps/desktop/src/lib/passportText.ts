// Пост-обработка текста Паспорта (суть, ключевые пункты) до рендера Markdown — ux-contracts §4.2.
import { isRawTechnicalId } from './displayLabel';

export interface PassportUser { name?: string; username?: string }
export type ResolvePassportUser = (id: string) => PassportUser | null | undefined;

export const PASSPORT_PERMALINK_LABEL = '↗ Сообщение';
/** MM-пермалинк: https://host/<team>/pl/<26-id>. */
export const MM_PERMALINK_RE = /^https?:\/\/[^/\s]+\/[^/\s]+\/pl\/[a-z0-9]{20,}(?:[/?#]\S*)?$/;

// Сначала целая Markdown-ссылка `[label](url)`, затем «голый» URL — иначе URL внутри ссылки оборачивается повторно.
const URL_SPLIT_RE = /(\[[^\]]*\]\(https?:\/\/[^)\s]+\)|https?:\/\/\S+)/;
const MD_LINK_RE = /^\[[^\]]*\]\(https?:\/\/[^)\s]+\)$/;
const URL_TAIL_RE = /[.,;:!?)\]…»"']+$/;
const ID = '[a-z0-9]{26}';
const PREFIX_FIRST_RE = new RegExp(`(^|\\n)[ \\t]*(${ID})[ \\t]*:[ \\t]*`, 'g');
const PREFIX_NEXT_RE = new RegExp(`(\\n)[ \\t]*(${ID})[ \\t]*:[ \\t]*`, 'g');
const LONE_ID_RE = new RegExp(`(^|[\\s(])(${ID})(?![\\w-])`, 'g');

const noUser: ResolvePassportUser = () => null;

function sanitizeFragment(text: string, first: boolean, resolve: ResolvePassportUser): string {
  const withPrefix = text.replace(first ? PREFIX_FIRST_RE : PREFIX_NEXT_RE, (_m, lead: string, id: string) => {
    if (!isRawTechnicalId(id)) return _m;
    const name = resolve(id)?.name?.trim();
    return name ? `${lead}${name}: ` : lead;
  });
  return withPrefix.replace(LONE_ID_RE, (m, lead: string, id: string) => {
    if (!isRawTechnicalId(id)) return m;
    const username = resolve(id)?.username?.replace(/^@/, '').trim();
    if (username) return `${lead}@${username}`;
    return /\s/.test(lead) && lead !== '\n' ? '' : lead;
  });
}

function sanitizeUrl(segment: string): string {
  if (MD_LINK_RE.test(segment)) return segment; // уже Markdown-ссылка — не оборачиваем (идемпотентность)
  const tail = segment.match(URL_TAIL_RE)?.[0] ?? '';
  const url = tail ? segment.slice(0, -tail.length) : segment;
  return MM_PERMALINK_RE.test(url) ? `[${PASSPORT_PERMALINK_LABEL}](${url})${tail}` : segment;
}

/** Префикс `<26-id>:` → `Имя:` или удаление; одиночный 26-id → `@username` или удаление; URL не трогаем; MM-пермалинк → чип. */
export function sanitizePassportText(text: string, resolveUser: ResolvePassportUser = noUser): string {
  if (!text) return '';
  return text
    .split(URL_SPLIT_RE)
    .map((part, i) => (i % 2 === 1 ? sanitizeUrl(part) : sanitizeFragment(part, i === 0, resolveUser)))
    .join('');
}
