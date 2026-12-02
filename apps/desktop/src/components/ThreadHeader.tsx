import { useState } from 'react';
import type { ExtendedPassport } from '../api';
import { displayChannelLabel, displayThreadTitle } from '../lib/displayLabel';
import { formatLlmReason, formatThreadStatusLabel } from '../lib/statusLabels';
import { AlertTriangleIcon, BellOffIcon, CopyIcon, HashIcon, LockIcon, MessageSquareIcon, UnlockIcon } from './icons';
import { DotMenu } from './menu/DotMenu';
import { buildThreadMenuItems } from './menu/threadMenuItems';
import { copyToClipboardSafe, type UndoNoticeFn } from './menu/menuActions';
import { useLlmAvailability } from '../hooks/useLlmAvailability';

export interface ThreadHeaderProps {
  passport: ExtendedPassport | null;
  isAlert?: boolean;
  isMuted?: boolean;
  enriching?: boolean;
  rightPanelOpen?: boolean;
  onSummarize?: () => void;
  onOpenPassport: () => void;
  onSavePassport?: (patch: Record<string, unknown>) => void;
  onExplain?: () => void;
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

export default function ThreadHeader(props: ThreadHeaderProps) {
  const { passport, isAlert, isMuted, enriching = false, rightPanelOpen = true, onSummarize, onOpenPassport, onSavePassport, onExplain } = props;
  const [copied, setCopied] = useState(false);
  const { llmAvailable, llmStatusReason } = useLlmAvailability();

  if (!passport) {
    return (
      <header className="thread-header slim-thread-header" data-testid="slim-thread-header">
        <span className="muted-text">Выберите тред слева</span>
      </header>
    );
  }

  const locked = Boolean(passport.title_locked);
  const title = displayThreadTitle({ passport_title: passport.title, is_dm: passport.is_dm });
  const place = displayChannelLabel(passport);
  const statusMeta = formatThreadStatusLabel(passport.status);
  const alertActive = Boolean(isAlert ?? passport.is_alert);
  const mutedActive = Boolean(isMuted ?? passport.is_muted);
  const summarizeBlocked = !llmAvailable;
  const summarizeHint = summarizeBlocked ? formatLlmReason(llmStatusReason, 'LLM недоступен — саммаризация отключена') : undefined;
  const menuItems = buildThreadMenuItems({
    threadId: passport.thread_id, mmUrl: props.mmUrl, postId: props.postId, llmAvailable, llmStatusReason,
    channelId: props.channelId ?? passport.channel_id ?? '', userId: props.userId,
    pinned: props.pinned, status: passport.status, channelNotifyEnabled: props.channelNotifyEnabled,
    quoteAuthor: props.quoteAuthor, quoteText: props.quoteText,
    onReload: props.onReload, onNotice: props.onNotice, onUndoNotice: props.onUndoNotice,
  });

  const handleCopyId = () => {
    void copyToClipboardSafe(passport.thread_id).then((ok) => {
      if (ok) { setCopied(true); window.setTimeout(() => setCopied(false), 1800); }
    });
  };

  return (
    <header className="thread-header slim-thread-header" data-testid="slim-thread-header">
      <div className="slim-header-main" data-testid="thread-header-row">
        <button
          type="button"
          className="lock slim-lock-btn"
          aria-label="Замок заголовка"
          aria-pressed={locked}
          title={locked ? 'Заголовок защищён от фонового LLM' : 'Защитить заголовок от LLM'}
          onClick={() => onSavePassport?.({ title_locked: locked ? 0 : 1 })}
        >
          {locked ? <LockIcon size={14} /> : <UnlockIcon size={14} />}
        </button>
        <strong className="thread-header-title" data-testid="thread-header-title">{title}</strong>
        <span className="thread-header-place" data-testid="thread-header-place">
          {passport.is_dm ? <MessageSquareIcon size={12} /> : <HashIcon size={12} />}
          <span>{place}</span>
        </span>
        <span className={`status-pill status-pill--${statusMeta.tone}`}>{statusMeta.label}</span>
        {alertActive && (
          <span className="badge badge-alert" data-testid="thread-header-alert-badge">
            <AlertTriangleIcon size={12} /><span>ALERT</span>
          </span>
        )}
        {mutedActive && (
          <span className="badge badge-muted" data-testid="thread-header-mute-badge">
            <BellOffIcon size={12} /><span>MUTE</span>
          </span>
        )}
      </div>
      <div className="slim-header-actions">
        {onSummarize && (
          <button type="button" className="btn-secondary slim-btn" data-testid="header-summarize-btn" onClick={onSummarize} disabled={enriching || summarizeBlocked} aria-disabled={enriching || summarizeBlocked} title={summarizeHint}>
            <span>{enriching ? 'Саммари…' : 'Саммаризировать'}</span>
          </button>
        )}
        {onSummarize && summarizeHint && (
          <span className="muted-text slim-llm-reason" data-testid="header-summarize-blocked-reason" role="status">{summarizeHint}</span>
        )}
        {onExplain && (
          <button type="button" className="btn-secondary slim-btn" data-testid="header-explain-btn" onClick={onExplain}>
            Explain
          </button>
        )}
        <button type="button" className="btn-secondary slim-btn" data-testid="header-copy-id-btn" onClick={handleCopyId} title={`Копировать ID: ${passport.thread_id}`}>
          <CopyIcon size={12} /><span>{copied ? 'ID ок' : 'ID'}</span>
        </button>
        {!rightPanelOpen && (
          <button type="button" className="btn-secondary slim-btn" data-testid="header-open-passport-btn" onClick={onOpenPassport}>
            Паспорт
          </button>
        )}
        <DotMenu items={menuItems} label="Меню чата" testId="chat-header-dot-menu" menuTestId="chat-header-dot-menu-surface" bindRowContextMenu={false} />
      </div>
    </header>
  );
}
