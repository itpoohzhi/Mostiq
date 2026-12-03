import { ChevronLeftIcon } from '../iconsExtra';
import { DotMenu } from '../menu/DotMenu';
import type { MenuItem } from '../menu/MenuSurface';
import './rowLayout.css';

export interface ChannelCrumbHeaderProps {
  channelTitle: string;
  isDm?: boolean;
  onBack: () => void;
  menuItems?: MenuItem[];
}

export function ChannelCrumbHeader({
  channelTitle,
  isDm = false,
  onBack,
  menuItems = [],
}: ChannelCrumbHeaderProps) {
  const cleanTitle = channelTitle.replace(/^[#@]\s*/, '');
  const prefix = isDm ? '@' : '#';
  return (
    <div className="channel-crumb-header" data-testid="channel-crumb-header">
      <button
        type="button"
        className="channel-crumb-back"
        data-testid="channels-back-btn"
        aria-label="Назад к списку каналов"
        title="Назад к списку каналов (Esc)"
        onClick={onBack}
      >
        <ChevronLeftIcon size={16} aria-hidden />
      </button>
      <span
        className="channel-crumb-title"
        data-testid="active-channel-title"
        aria-current="page"
      >
        {prefix} {cleanTitle}
      </span>
      {menuItems.length > 0 && (
        <DotMenu
          items={menuItems}
          label="Действия с каналом"
          testId="channel-crumb-menu"
          menuTestId="channel-crumb-menu-surface"
        />
      )}
    </div>
  );
}
