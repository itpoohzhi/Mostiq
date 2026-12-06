import { memo } from 'react';

export const MAX_EXPANDED_BOT_ITEMS = 20;

export const UnreadDivider = memo(function UnreadDivider({ label = 'Новые сообщения' }: { label?: string }) {
  return (
    <div className="feed-unread-divider" role="separator" data-testid="feed-unread-divider">
      <span className="feed-unread-divider__line" aria-hidden="true" />
      <span className="feed-unread-divider__label">{label}</span>
      <span className="feed-unread-divider__line" aria-hidden="true" />
    </div>
  );
});

export interface JumpToBottomPillProps {
  visible: boolean;
  unreadCount?: number;
  direction?: 'down' | 'up';
  onClick: () => void;
}

export const JumpToBottomPill = memo(function JumpToBottomPill({
  visible,
  unreadCount = 0,
  direction = 'down',
  onClick,
}: JumpToBottomPillProps) {
  if (!visible) return null;
  const arrow = direction === 'up' ? '↑' : '↓';
  return (
    <button
      type="button"
      className="feed-jump-bottom"
      data-testid="jump-to-bottom-pill"
      data-feed-unread-pill={unreadCount > 0 ? 'true' : undefined}
      onClick={onClick}
    >
      {unreadCount > 0 ? `${arrow} ${unreadCount} новых` : `${arrow} К новым`}
    </button>
  );
});

export interface BotCollapseBannerProps {
  collapsedCount: number;
  expanded: boolean;
  onToggle: () => void;
}

export const BotCollapseBanner = memo(function BotCollapseBanner({
  collapsedCount,
  expanded,
  onToggle,
}: BotCollapseBannerProps) {
  if (collapsedCount <= 1) return null;
  const hiddenCount = collapsedCount - 1;
  const capped = Math.min(collapsedCount, MAX_EXPANDED_BOT_ITEMS);
  return (
    <button
      type="button"
      className="bot-collapse-toggle"
      data-testid="bot-collapse-toggle"
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded
        ? 'Свернуть повторные сообщения бота'
        : `Ещё ${hiddenCount} похожих (показать до ${capped})`}
    </button>
  );
});
