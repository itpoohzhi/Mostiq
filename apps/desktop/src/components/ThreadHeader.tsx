// Шапка текущего чата/треда: заголовок, канал, бейджи alert/mute, AI-саммаризация и меню «три точки».
// StickyPassport рендерится внутри (data-testid="sticky-passport" сохранён) для совместимости
// с gui.test.tsx и App.test.tsx: sticky остаётся потомком .thread-pane при замене в App.
import StickyPassport, { type ExtendedPassport } from './StickyPassport';
import { displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { AlertTriangleIcon, BellOffIcon, HashIcon, MessageSquareIcon } from './icons';
import { DotMenu } from './menu/DotMenu';
import { buildThreadMenuItems, type ThreadMenuEntry } from './menu/threadMenuItems';
import type { UndoNoticeFn } from './menu/menuActions';

export interface ThreadHeaderProps {
  passport: ExtendedPassport | null;
  isAlert?: boolean;
  isMuted?: boolean;
  enriching?: boolean;
  onSummarize?: () => void;
  onOpenPassport: () => void;
  mmUrl?: string;
  postId?: string;
  channelId?: string;
  userId?: string;
  pinned?: boolean;
  channelNotifyEnabled?: boolean;
  quoteAuthor?: string;
  quoteText?: string;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
}

interface HeaderRowProps {
  passport: ExtendedPassport;
  isAlert: boolean;
  isMuted: boolean;
  enriching: boolean;
  onSummarize?: () => void;
  menuItems: ThreadMenuEntry[];
}

function HeaderRow({ passport, isAlert, isMuted, enriching, onSummarize, menuItems }: HeaderRowProps) {
  const title = displayThreadTitle({ passport_title: passport.title, is_dm: passport.is_dm });
  const place = displayChannelLabel(passport);
  return (
    <header className="thread-header-row sticky-passport-row" data-testid="thread-header-row">
      <strong className="thread-header-title sticky-passport-title" data-testid="thread-header-title">{title}</strong>
      <span className="thread-header-place sticky-passport-place" data-testid="thread-header-place">
        {passport.is_dm ? <MessageSquareIcon size={12} /> : <HashIcon size={12} />}<span>{place}</span>
      </span>
      {isAlert && (
        <span className="badge badge-alert alert-badge" data-testid="thread-header-alert-badge">
          <AlertTriangleIcon size={12} /><span>ALERT</span>
        </span>
      )}
      {isMuted && (
        <span className="badge badge-muted muted-badge" data-testid="thread-header-mute-badge">
          <BellOffIcon size={12} /><span>MUTE</span>
        </span>
      )}
      {onSummarize && (
        <button
          type="button" className="btn-secondary" data-testid="thread-header-summarize-btn"
          disabled={enriching} title={enriching ? 'Идёт саммаризация треда' : 'AI-саммаризация треда'} onClick={onSummarize}
        >
          {enriching ? 'Саммаризация…' : 'AI-саммаризация'}
        </button>
      )}
      <DotMenu
        items={menuItems} label="Меню чата" testId="chat-header-dot-menu"
        menuTestId="chat-header-dot-menu-surface" bindRowContextMenu={false}
      />
    </header>
  );
}

export default function ThreadHeader(props: ThreadHeaderProps) {
  const { passport, isAlert, isMuted, enriching, onSummarize, onOpenPassport } = props;
  if (!passport) {
    return (
      <div className="thread-header" data-testid="thread-header">
        <StickyPassport passport={null} onOpenPassport={onOpenPassport} />
      </div>
    );
  }
  const alertActive = Boolean(isAlert ?? passport.is_alert);
  const mutedActive = Boolean(isMuted ?? passport.is_muted);
  const menuItems = buildThreadMenuItems({
    threadId: passport.thread_id, mmUrl: props.mmUrl, postId: props.postId,
    channelId: props.channelId ?? passport.channel_id ?? '', userId: props.userId,
    pinned: props.pinned, status: passport.status, channelNotifyEnabled: props.channelNotifyEnabled,
    quoteAuthor: props.quoteAuthor, quoteText: props.quoteText,
    onReload: props.onReload, onNotice: props.onNotice, onUndoNotice: props.onUndoNotice,
  });
  return (
    <div className="thread-header" data-testid="thread-header">
      <HeaderRow
        passport={passport} isAlert={alertActive} isMuted={mutedActive}
        enriching={Boolean(enriching)} onSummarize={onSummarize} menuItems={menuItems}
      />
      <StickyPassport
        passport={passport} isAlert={isAlert} isMuted={isMuted} enriching={enriching}
        onSummarize={onSummarize} onOpenPassport={onOpenPassport}
      />
    </div>
  );
}