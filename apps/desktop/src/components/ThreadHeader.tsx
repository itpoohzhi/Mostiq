import type { ExtendedPassport } from '../api';
import { displayThreadTitle, formatPlaceBadge, THREAD_TITLE_MAX_HEADER } from '../lib/displayLabel';
import { formatThreadStatusLabel } from '../lib/statusLabels';
import { AlertTriangleIcon, BellOffIcon, LockIcon, UnlockIcon } from './icons';
import { CompactMarkdown } from './feed/CompactMarkdown';
import { DotMenu } from './menu/DotMenu';
import { buildThreadMenuItems } from './menu/threadMenuItems';
import type { ThreadMenuAction, UndoNoticeFn } from './menu/menuActions';
import { useLlmAvailability } from '../hooks/useLlmAvailability';
import { isCriticalThreadStatus, resolveTriageExplainText } from './threadHeaderModel';
import { normalizeThreadSubject } from './threadSubject';
import { ThreadHeaderMeta } from './ThreadHeaderMeta';
import { CustomStatusEmoji } from './status/CustomStatusEmoji';
import type { CustomStatusDto } from '../api/types-presence';

export interface ThreadHeaderProps {
  passport: ExtendedPassport | null;
  isAlert?: boolean; isMuted?: boolean; enriching?: boolean; rightPanelOpen?: boolean;
  postsCount?: number; lastPostAt?: number; lastIsMe?: boolean; needsReplyReason?: string | null;
  onTriage?: (action: ThreadMenuAction) => void;
  onSummarize?: () => void; onOpenPassport: () => void;
  onSavePassport?: (patch: Record<string, unknown>) => void; onExplain?: () => void;
  onOpenChannel?: (channelId: string) => void;
  mmUrl?: string; postId?: string; channelId?: string; userId?: string;
  pinned?: boolean; channelNotifyEnabled?: boolean; quoteAuthor?: string; quoteText?: string;
  onReload?: () => void; onNotice?: (message: string) => void; onUndoNotice?: UndoNoticeFn;
  scrolled?: boolean;
  /** Полный текст корневого поста для 2-строчной шапки, если автопаспорт пуст или короче. */
  rootText?: string | null;
  /** Имя собеседника для заголовка личной переписки. */
  peerName?: string | null;
  customStatus?: CustomStatusDto | null;
  /** SSOT доступности LLM от родителя; без него шапка подписывается сама. */
  llmAvailable?: boolean;
  llmStatusReason?: string | null;
}

const PLACEHOLDER_TITLE_RE = /^(?:тред без темы|без темы|тред без заголовка|без заголовка)$/i;
function cleanHeaderCandidate(value?: string | null): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && !PLACEHOLDER_TITLE_RE.test(text) ? text : '';
}
function resolveHeaderTitleSource(passport: ExtendedPassport, rootText?: string | null): string {
  const locked = Boolean(passport.title_locked);
  const pTitle = cleanHeaderCandidate(passport.title);
  if (locked || passport.is_dm) return pTitle || (locked && typeof passport.title === 'string' ? passport.title.trim() : '');
  const rText = cleanHeaderCandidate(rootText ?? (passport as ExtendedPassport & { root_text?: string | null }).root_text);
  if (!pTitle) return rText;
  if (!rText || passport.title_source === 'llm') return pTitle;
  return rText.length > pTitle.length ? rText : pTitle;
}

export default function ThreadHeader(props: ThreadHeaderProps) {
  const { passport, isAlert, isMuted, rightPanelOpen, postsCount, lastIsMe, needsReplyReason, onTriage, onSummarize, onOpenPassport, onSavePassport, onExplain } = props;
  // Если родитель передал статус LLM, собственный запрос/подписка не нужны (coreReady=false отключает хук).
  const fallbackLlm = useLlmAvailability({ coreReady: props.llmAvailable === undefined });
  const llmAvailable = props.llmAvailable ?? fallbackLlm.llmAvailable;
  const llmStatusReason = props.llmAvailable !== undefined ? (props.llmStatusReason ?? null) : fallbackLlm.llmStatusReason;
  const scrolled = props.scrolled ? 'true' : undefined;

  if (!passport) {
    return (
      <header className="thread-header slim-thread-header" data-testid="slim-thread-header" data-scrolled={scrolled ? 'true' : undefined}>
        <div className="slim-header-main" data-testid="thread-header-row"><span className="muted-text">Выберите тред</span></div>
      </header>
    );
  }

  const locked = Boolean(passport.title_locked);
  const peerName = props.peerName ?? (passport as ExtendedPassport & { peer_name?: string | null }).peer_name ?? null;
  const titleSource = resolveHeaderTitleSource(passport, props.rootText);
  const title = displayThreadTitle({ passport_title: titleSource, is_dm: passport.is_dm, peer_name: peerName }, { maxLen: THREAD_TITLE_MAX_HEADER });
  const fullTitle = normalizeThreadSubject(titleSource, { maxLen: THREAD_TITLE_MAX_HEADER, fallback: title }).full || title;
  const place = formatPlaceBadge(passport);
  const statusMeta = formatThreadStatusLabel(passport.status);
  const explainText = resolveTriageExplainText({ status: passport.status, lastIsMe, needsReplyReason });
  const alertActive = Boolean(isAlert ?? passport.is_alert);
  const mutedActive = Boolean(isMuted ?? passport.is_muted);
  const targetChannelId = props.channelId || passport.channel_id || '';
  const canOpenChannel = Boolean(targetChannelId && props.onOpenChannel);
  const resolvedCount = postsCount ?? passport.posts_count ?? undefined;
  const passportWithTs = passport as ExtendedPassport & { last_post_at?: number };
  const lastPostAt = Number(props.lastPostAt ?? passportWithTs.last_post_at ?? 0);
  const menuItems = buildThreadMenuItems({
    threadId: passport.thread_id, mmUrl: props.mmUrl, postId: props.postId, llmAvailable, llmStatusReason,
    channelId: props.channelId ?? passport.channel_id ?? '', userId: props.userId, pinned: props.pinned,
    status: passport.status, lastIsMe, needsReplyReason, postsCount, channelNotifyEnabled: props.channelNotifyEnabled,
    enriching: props.enriching, quoteAuthor: props.quoteAuthor, quoteText: props.quoteText,
    onSummarize, onExplain, onTriage, onOpenPassport: !rightPanelOpen ? onOpenPassport : undefined,
    onReload: props.onReload, onNotice: props.onNotice, onUndoNotice: props.onUndoNotice,
  });

  const badges = (
    <>
      {isCriticalThreadStatus(passport.status) ? (
        <span className={`status-pill status-pill--${statusMeta.tone}`} data-testid="thread-status-badge" title={explainText}>
          {statusMeta.label}
        </span>
      ) : (
        <span className={`status-dot status-dot--${statusMeta.tone}`} data-testid="thread-status-dot"
          title={`${statusMeta.label} · ${explainText}`} aria-label={statusMeta.label} />
      )}
      {alertActive && <span className="badge badge-alert" data-testid="thread-header-alert-badge"><AlertTriangleIcon size={12} /><span>ALERT</span></span>}
      {mutedActive && <span className="badge badge-muted" data-testid="thread-header-mute-badge"><BellOffIcon size={12} /><span>MUTE</span></span>}
    </>
  );

  return (
    <header className="thread-header slim-thread-header" data-testid="slim-thread-header" data-scrolled={scrolled ? 'true' : undefined}>
      <div className="slim-header-main" data-testid="thread-header-row">
        <button type="button" className="lock slim-lock-btn" aria-label="Замок заголовка" aria-pressed={locked}
          title={locked ? 'Заголовок защищён от фонового LLM' : 'Защитить заголовок от LLM'}
          onClick={() => onSavePassport?.({ title_locked: locked ? 0 : 1 })}>
          {locked ? <LockIcon size={14} /> : <UnlockIcon size={14} />}
        </button>
        <strong className="thread-header-title" data-testid="thread-header-title" title={fullTitle}>
          <CompactMarkdown text={title} interactive onNotice={props.onNotice} />
        </strong>
        <CustomStatusEmoji customStatus={props.customStatus} />
        <div className="slim-header-actions">
          <DotMenu items={menuItems} label="Меню чата" testId="chat-header-dot-menu"
            menuTestId="chat-header-dot-menu-surface" className="thread-head__dot-trigger" bindRowContextMenu={false} />
        </div>
      </div>
      <ThreadHeaderMeta
        place={place}
        canOpenChannel={canOpenChannel}
        onOpenPlace={() => props.onOpenChannel?.(targetChannelId)}
        fixedTitle={locked}
        lastPostAt={lastPostAt}
        postsCount={resolvedCount}
        badges={badges}
      />
    </header>
  );
}
