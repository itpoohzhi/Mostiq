import { memo } from 'react';
import type { CSSProperties } from 'react';
import type { PresenceStatus } from '../../api/types-presence';

export interface PresenceBadgeProps {
  status: PresenceStatus;
  /** Диаметр бейджа в px; для аватара 24px — 10, для 32px — 12. */
  size?: number;
  className?: string;
  style?: CSSProperties;
}

const LABELS: Record<PresenceStatus, string> = {
  online: 'В сети',
  away: 'Отошёл',
  dnd: 'Не беспокоить',
  offline: 'Не в сети',
};

const COLORS: Record<PresenceStatus, string> = {
  online: 'var(--presence-online)',
  away: 'var(--presence-away)',
  dnd: 'var(--presence-dnd)',
  offline: 'var(--presence-offline)',
};

const RING_BG = 'var(--presence-ring-bg)';

export const presenceLabel = (status: PresenceStatus): string => LABELS[status];

/** Глиф внутри бейджа в системе координат 12×12. */
function Glyph({ status }: { status: PresenceStatus }) {
  const stroke = { fill: 'none', stroke: 'var(--presence-glyph-fg)', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  switch (status) {
    case 'online':
      return <path d="M3.2 6.2 5.2 8.1 8.9 4.3" {...stroke} />;
    case 'away':
      return <path d="M6 3.2V6l1.9 1.2" {...stroke} />;
    case 'dnd':
      return <path d="M3.4 6h5.2" {...stroke} />;
    case 'offline':
      // Серое кольцо: центр в цвет подложки, внешнее кольцо — цвет статуса.
      return <circle cx="6" cy="6" r="2.3" fill={RING_BG} />;
  }
}

/** Компактный угловой бейдж активности: online ✓, away часы, dnd минус, offline кольцо. */
export const PresenceBadge = memo(function PresenceBadge({ status, size = 12, className, style }: PresenceBadgeProps) {
  const label = presenceLabel(status);
  const base = `presence-badge presence-badge--${status}`;
  const rootStyle: CSSProperties = {
    display: 'inline-flex',
    width: size,
    height: size,
    flex: `0 0 ${size}px`,
    borderRadius: '50%',
    // Кольцо цвета подложки отделяет бейдж от аватара.
    boxShadow: `0 0 0 1.5px ${RING_BG}`,
    lineHeight: 0,
    ...style,
  };
  return (
    <span
      className={className ? `${base} ${className}` : base}
      style={rootStyle}
      role="img"
      aria-label={label}
      title={label}
      data-testid="presence-badge"
      data-status={status}
    >
      <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true" focusable="false">
        <circle cx="6" cy="6" r="6" fill={COLORS[status]} />
        <Glyph status={status} />
      </svg>
    </span>
  );
});
