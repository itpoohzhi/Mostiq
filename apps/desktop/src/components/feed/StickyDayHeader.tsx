export interface StickyDayHeaderProps {
  label: string;
  visible: boolean;
}

export function StickyDayHeader({ label, visible }: StickyDayHeaderProps) {
  if (!visible || !label) return null;
  return (
    <div className="feed-sticky-day" aria-hidden="true">
      <span className="feed-sticky-day__pill" data-testid="sticky-day-header">{label}</span>
    </div>
  );
}
