import { useRef } from 'react';
import type { PresenceStatus } from '../../api/types-presence';
import { useMenuKeyboard } from '../../hooks/useMenuKeyboard';
import { ChevronIcon } from '../icons';

export interface StatusMenuProps {
  status: PresenceStatus;
  /** Вызывается только по явному клику/Enter пользователя; TopBar связывает с confirm_token + updateMyPresence. */
  onSelectStatus: (status: PresenceStatus) => void;
  disabled?: boolean;
}

export const STATUS_OPTIONS: ReadonlyArray<{ value: PresenceStatus; label: string }> = [
  { value: 'online', label: 'В сети' },
  { value: 'away', label: 'Отошёл' },
  { value: 'dnd', label: 'Не беспокоить' },
  { value: 'offline', label: 'Не в сети' },
];

export const presenceStatusLabel = (status: PresenceStatus): string => STATUS_OPTIONS.find((o) => o.value === status)?.label ?? status;
const labelOf = presenceStatusLabel;

/** Выпадающий выбор статуса присутствия в TopBar (без <button> внутри header, как TeamSwitcher). */
export function StatusMenu({ status, onSelectStatus, disabled = false }: StatusMenuProps) {
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const summaryRef = useRef<HTMLElement | null>(null);
  const { onToggle, onMenuKeyDown } = useMenuKeyboard(detailsRef, summaryRef);

  const choose = (next: PresenceStatus) => {
    if (detailsRef.current) detailsRef.current.open = false;
    summaryRef.current?.focus();
    if (next !== status) onSelectStatus(next);
  };

  return (
    <details
      ref={detailsRef}
      className="topbar-team-details topbar-status-details"
      data-testid="status-menu"
      onToggle={onToggle}
      aria-disabled={disabled || undefined}
      onClickCapture={(e) => {
        if (disabled) { e.preventDefault(); e.stopPropagation(); }
      }}
    >
      <summary
        ref={summaryRef}
        className="topbar-team-summary topbar-status-summary"
        data-testid="status-menu-summary"
        aria-haspopup="menu"
        title={`Статус: ${labelOf(status)}`}
      >
        <span className={`presence-dot presence-dot--${status}`} aria-hidden="true" />
        <span className="topbar-team-name" data-testid="status-menu-active-label">{labelOf(status)}</span>
        <ChevronIcon size={12} aria-hidden />
      </summary>
      <div
        className="topbar-team-menu topbar-status-menu"
        role="menu"
        aria-label="Мой статус в Mattermost"
        data-testid="status-menu-list"
        onKeyDown={onMenuKeyDown}
      >
        {STATUS_OPTIONS.map((opt) => {
          const checked = opt.value === status;
          return (
            <div
              key={opt.value}
              role="menuitemradio"
              aria-checked={checked}
              tabIndex={checked ? 0 : -1}
              className="topbar-team-option"
              data-testid={`status-option-${opt.value}`}
              onClick={() => choose(opt.value)}
            >
              <span className={`presence-dot presence-dot--${opt.value}`} aria-hidden="true" />
              <span className="topbar-team-option__label">{opt.label}</span>
            </div>
          );
        })}
      </div>
    </details>
  );
}
