import { type ReactNode } from 'react';
import { ThemePresetGrid } from './ThemePresetGrid';

export interface AppearanceSectionProps {
  theme: string;
  onChange: (theme: string) => void;
  statusText?: string | null;
  degraded_legacy_core?: boolean;
  knobsSlot?: ReactNode;
  onResetToPreset?: () => void;
  disabled?: boolean;
}

/** Settings section for selecting and previewing the desktop UI theme. */
export function AppearanceSection({
  theme,
  onChange,
  statusText = null,
  degraded_legacy_core = false,
  knobsSlot = null,
  onResetToPreset,
  disabled = false,
}: AppearanceSectionProps) {
  const status = statusText ?? (degraded_legacy_core ? 'Ядро не отвечает: настройки ограничены' : '');

  return (
    <section className="settings-section" data-testid="appearance-settings" aria-labelledby="appearance-heading">
      <h3 id="appearance-heading" className="caption">Внешний вид</h3>
      <div className="settings-subsection">
        <h4 id="appearance-themes-heading" className="caption">Темы</h4>
        <ThemePresetGrid
          value={theme}
          onChange={onChange}
          disabled={disabled}
          aria-labelledby="appearance-themes-heading"
        />
        {knobsSlot}
        {onResetToPreset && (
          <button type="button" className="settings-action" onClick={onResetToPreset} disabled={disabled}>
            Сбросить к пресету
          </button>
        )}
      </div>
      <p className="settings-status" role="status" aria-live="polite" data-testid="theme-status">{status}</p>
    </section>
  );
}

export default AppearanceSection;