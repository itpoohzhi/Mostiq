import { BellIcon, BellOffIcon } from '../icons';
import { VolumeIcon, VolumeOffIcon } from '../SoundIcons';
import './rowLayout.css';

export interface RowNotifyTogglesProps {
  rowKey: string;
  notifyEnabled: boolean;
  soundEnabled: boolean;
  onToggleNotify: () => void;
  onToggleSound: () => void;
}

export function RowNotifyToggles({
  rowKey,
  notifyEnabled,
  soundEnabled,
  onToggleNotify,
  onToggleSound,
}: RowNotifyTogglesProps) {
  return (
    <span className="row-notify-toggles" style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
      <button
        type="button"
        className={`row-notify-btn ${notifyEnabled ? '' : 'is-off'}`}
        data-testid={`row-notify-btn-${rowKey}`}
        aria-pressed={notifyEnabled}
        aria-label={notifyEnabled ? 'Уведомления включены — нажать чтобы отключить' : 'Уведомления отключены — нажать чтобы включить'}
        title={notifyEnabled ? 'Отключить уведомления' : 'Включить уведомления'}
        onClick={(e) => { e.stopPropagation(); onToggleNotify(); }}
      >
        {notifyEnabled ? <BellIcon size={12} aria-hidden /> : <BellOffIcon size={12} aria-hidden />}
      </button>
      <button
        type="button"
        className={`row-notify-btn ${soundEnabled ? '' : 'is-off'}`}
        data-testid={`row-sound-btn-${rowKey}`}
        aria-pressed={soundEnabled}
        aria-label={soundEnabled ? 'Звук включён — нажать чтобы отключить' : 'Звук отключён — нажать чтобы включить'}
        title={soundEnabled ? 'Отключить звук' : 'Включить звук'}
        onClick={(e) => { e.stopPropagation(); onToggleSound(); }}
      >
        {soundEnabled ? <VolumeIcon size={12} aria-hidden /> : <VolumeOffIcon size={12} aria-hidden />}
      </button>
    </span>
  );
}
