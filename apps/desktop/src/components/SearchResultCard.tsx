import type { ReactNode } from 'react';
import { useProxyIcon } from '../hooks/useAvatar';
import { Avatar } from './avatar/Avatar';
import { CompactMarkdown } from './feed/CompactMarkdown';
import {
  displayThreadTitle, formatPlaceBadge, resolveAuthorDisplay, type AuthorDisplayInput,
} from '../lib/displayLabel';
import { authorInitial, formatSearchTime } from '../lib/searchCardFormat';
import type { SearchHitItem } from './SearchWorkspace';
import '../styles/search.css';
import '../styles/search-card.css';

export interface SnippetSegment { text: string; mark: boolean }

interface Props {
  threadId: string;
  title: string;
  hits: SearchHitItem[];
  visitedIds?: Record<string, boolean>;
  onSelectHit: (hit: SearchHitItem) => void;
}

/** Нормализация диапазонов: сортировка, ограничение длиной, слияние пересечений. */
function mergeRanges(input: unknown, len: number): Array<[number, number]> {
  const raw = Array.isArray(input) ? input : [];
  const valid = raw
    .filter((r) => Array.isArray(r))
    .map((r): [number, number] => [Math.max(0, Math.floor(Number(r[0]))), Math.min(len, Math.floor(Number(r[1])))])
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a)
    .sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const r of valid) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

/** Разбор текста хита на обычные и подсвеченные сегменты (context_ranges либо [..] в snippet). */
export function parseSnippetSegments(hit: SearchHitItem): SnippetSegment[] {
  const out: SnippetSegment[] = [];
  const ctx = hit.context ?? '';
  if (ctx) {
    const ranges = mergeRanges(hit.context_ranges, ctx.length);
    if (!ranges.length) return [{ text: ctx, mark: false }];
    let pos = 0;
    for (const [s, e] of ranges) {
      if (s > pos) out.push({ text: ctx.slice(pos, s), mark: false });
      out.push({ text: ctx.slice(s, e), mark: true });
      pos = e;
    }
    if (pos < ctx.length) out.push({ text: ctx.slice(pos), mark: false });
    return out;
  }
  const snippet = hit.snippet ?? '';
  const re = /\[([^\]]+)\]/g;
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(snippet))) {
    if (m.index > pos) out.push({ text: snippet.slice(pos, m.index), mark: false });
    out.push({ text: m[1], mark: true });
    pos = m.index + m[0].length;
  }
  if (!out.length) return snippet ? [{ text: snippet, mark: false }] : [];
  if (pos < snippet.length) out.push({ text: snippet.slice(pos), mark: false });
  return out;
}

function BotIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.4">
      <rect x="3" y="5" width="10" height="8" rx="2" />
      <path d="M8 2v3M6 9h.01M10 9h.01" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Аватар 24 px (UX-v19): реальный <Avatar> человека при наличии user_id, иконка бота (proxy-icon → BotIcon),
 * иначе инициал автора («?» для незагруженного) — без запросов за картинкой.
 */
function HitAvatar({ hit, name }: { hit: SearchHitItem; name: string }) {
  const botIcon = useProxyIcon(hit.is_bot ? hit.override_icon_url ?? undefined : undefined);
  const userId = (hit.user_id ?? '').trim();
  const initial = hit.author_initial || authorInitial(name, hit.author_username);
  const human = !hit.is_bot && userId.length > 0;
  const cls = ['search-hit__avatar', hit.is_bot ? 'is-bot' : '', human || botIcon.url ? 'has-media' : ''].filter(Boolean).join(' ');
  let content: ReactNode = initial;
  if (hit.is_bot) {
    content = botIcon.url
      ? <img src={botIcon.url} alt="" width={24} height={24} className="search-hit__avatar-img" referrerPolicy="no-referrer" draggable={false} />
      : <BotIcon />;
  } else if (human) {
    content = <Avatar userId={userId} name={name || hit.author_username || undefined} size={24} />;
  }
  return <span className={cls} aria-hidden="true" data-testid="search-hit-avatar">{content}</span>;
}

/** Автор хита: честное имя, @логин, бейдж BOT; пустой блок не рендерится. */
function HitAuthor({ hit }: { hit: SearchHitItem }) {
  const { label, state } = resolveAuthorDisplay({
    author: hit.author,
    username: hit.author_username,
    hydrate_state: hit.hydrate_state as AuthorDisplayInput['hydrate_state'],
  });
  const name = state !== 'unresolved' ? label : '';
  const username = (hit.author_username ?? '').trim().replace(/^@/, '');
  const handle = username && `@${username}` !== name ? `@${username}` : '';
  const unresolved = !hit.is_bot && !name && !handle && hit.hydrate_state === 'unresolved';
  if (!hit.is_bot && !name && !handle && !unresolved) return null;
  return (
    <span className="search-hit__author">
      <HitAvatar hit={hit} name={name} />
      {hit.is_bot && <span className="search-hit__bot-badge">BOT</span>}
      {name && <span className="search-hit__name">{name}</span>}
      {handle && <span className="search-hit__username">{handle}</span>}
      {unresolved && <span className="search-hit__name is-muted" data-testid="search-hit-unresolved">Автор не загружен</span>}
    </span>
  );
}

function resolveMatchBadge(hit: SearchHitItem): string | null {
  const by = Array.isArray(hit.matched_by) ? hit.matched_by : [];
  if (by.includes('fts') && by.includes('vector')) return 'Текст + Смысл';
  if (by.includes('vector')) return 'Смысл';
  if (by.includes('fts')) return 'Текст';
  if (hit.match_kind === 'hybrid') return 'Текст + Смысл';
  if (hit.match_kind === 'semantic') return 'Смысл';
  if (hit.match_kind === 'phrase' || hit.match_kind === 'all_terms' || hit.match_kind === 'expanded' || hit.match_kind === 'thread_meta') return 'Текст';
  return null;
}

function HitHead({ hit, visited }: { hit: SearchHitItem; visited: boolean }) {
  const date = hit.ts > 0 ? new Date(hit.ts) : null;
  const validDate = date && !Number.isNaN(date.getTime()) ? date : null;
  const matchBadge = resolveMatchBadge(hit);
  const hasAuthor = Boolean(hit.is_bot || hit.author || hit.author_username || hit.hydrate_state === 'unresolved');
  if (!hasAuthor && !validDate && !visited && !matchBadge && typeof hit.is_root !== 'boolean') return null;
  return (
    <span className="search-hit__head">
      <HitAuthor hit={hit} />
      <span className="search-hit__meta-right">
        {matchBadge && <span className="search-hit__kind" data-testid="search-match-badge">{matchBadge}</span>}
        {typeof hit.is_root === 'boolean' && (
          <span className="search-hit__kind" data-testid="search-hit-kind">{hit.is_root ? 'Тема' : 'Ответ'}</span>
        )}
        {validDate && (
          <time
            className="search-hit__time tabular-nums"
            dateTime={validDate.toISOString()}
            title={validDate.toLocaleString('ru-RU')}
          >
            {formatSearchTime(hit.ts)}
          </time>
        )}
        {visited && <span className="visited-badge" data-testid="visited-badge">Просмотрено</span>}
      </span>
    </span>
  );
}

function HitBody({ hit }: { hit: SearchHitItem }) {
  const segments = parseSnippetSegments(hit);
  if (!segments.length) return null;
  if (segments.length === 1 && !segments[0].mark) {
    return (
      <span className="search-hit__body search-hit-snippet" data-testid="search-hit-snippet">
        <span className="search-hit__flow"><CompactMarkdown text={segments[0].text} interactive={false} /></span>
      </span>
    );
  }
  return (
    <span className="search-hit__body search-hit-snippet" data-testid="search-hit-snippet">
      <span className="search-hit__flow">
        {segments.map((seg, i) => (seg.mark
          ? <mark key={i} className="search-mark">{seg.text}</mark>
          : <span key={i} className="search-seg"><CompactMarkdown text={seg.text} interactive={false} /></span>))}
      </span>
    </span>
  );
}

/** Карточка группы результатов поиска: общая для SearchWorkspace и SearchDialog. */
export default function SearchResultCard({ threadId, title, hits, visitedIds = {}, onSelectHit }: Props) {
  const first = hits[0];
  const resolvedTitle = displayThreadTitle({
    title,
    is_dm: first?.is_dm,
    peer_name: first?.peer_name || first?.channel_display_name,
  });
  const hasPlace = Boolean(first && (first.channel_display_name || first.channel_name || first.peer_name || first.is_dm));
  const count = first?.matches_count ?? hits.length;
  const replies = typeof first?.reply_count === 'number' && first.reply_count > 0 ? first.reply_count : 0;
  return (
    <section className="search-group search-group-card" data-testid="search-group" data-thread-id={threadId}>
      <div className="search-group-head">
        <h3 className="search-group-title"><CompactMarkdown text={resolvedTitle} interactive={false} /></h3>
        <div className="search-group-meta">
          {hasPlace && (
            <span className="search-place-badge" data-testid="search-place-badge">
              {formatPlaceBadge({
                resolved_display_name: first.channel_display_name,
                channel_name: first.channel_name,
                peer_name: first.peer_name,
                is_dm: first.is_dm,
                kind: first.channel_type,
              })}
            </span>
          )}
          {count > 0 && <span className="search-count-badge" data-testid="search-matches-count">{count} совп.</span>}
          {replies > 0 && <span className="search-count-badge" data-testid="search-reply-count">{replies} отв.</span>}
        </div>
      </div>
      <ul>
        {hits.map((hit) => {
          const visited = Boolean(visitedIds[hit.message_id] || hit.visited || hit.is_visited);
          return (
            <li key={hit.message_id}>
              <button
                type="button"
                className={visited ? 'search-hit is-visited' : 'search-hit'}
                data-testid={`search-hit-${hit.message_id}`}
                onClick={() => onSelectHit(hit)}
              >
                <HitHead hit={hit} visited={visited} />
                <HitBody hit={hit} />
                {hit.llm_reason && (
                  <span className="search-hit__llm-reason" data-testid="search-hit-llm-reason">✦ {hit.llm_reason}</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
