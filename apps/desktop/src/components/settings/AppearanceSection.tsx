import { type ReactNode } from 'react';
import type { UiAppearance } from '../../api/types';
import { SettingsAccordion } from './SettingsAccordion';
import { StyleKnobs } from './StyleKnobs';
import { ThemePresetGrid } from './ThemePresetGrid';

export interface AppearanceSectionProps {
  theme: string;
  onChange: (theme: string) => void;
  appearance?: UiAppearance;
  onAppearanceChange?: (patch: Partial<UiAppearance>) => void;
  statusText?: string | null;
  degradedLegacyCore?: boolean;
  degraded_legacy_core?: boolean;
  knobsSlot?: ReactNode;
  overridesSlot?: ReactNode;
  onResetToPreset?: () => void;
  disabled?: boolean;
}

/** Theme preset, appearance controls, reset action and persistence status. */
export function AppearanceSection({
  theme,
  onChange,
  appearance,
  onAppearanceChange,
  statusText = null,
  degradedLegacyCore = false,
  degraded_legacy_core = false,
  knobsSlot = null,
  overridesSlot = null,
  onResetToPreset,
  disabled = false,
}: AppearanceSectionProps) {
  const degraded = degradedLegacyCore || degraded_legacy_core;
  const controlsDisabled = disabled || degraded;
  // REQ-03: тонкая настройка темы свёрнута по умолчанию за аккордеоном.
  const overridesContent = overridesSlot ? (
    <SettingsAccordion title="Тонкая настройка темы" defaultOpen={false} testId="theme-overrides-accordion">
      {overridesSlot}
    </SettingsAccordion>
  ) : null;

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
        {degraded && (
          <p className="settings-warning" role="status" data-testid="legacy-core-banner">
            Ядро не поддерживает настройки вида — обновите ядро
          </p>
        )}
        {appearance && onAppearanceChange ? (
          <StyleKnobs
            appearance={appearance}
            onChange={onAppearanceChange}
            disabled={controlsDisabled}
            overridesSlot={overridesContent}
          />
        ) : knobsSlot}
        {onResetToPreset && (
          <button
            type="button"
            className="settings-action"
            onClick={onResetToPreset}
            disabled={controlsDisabled}
            data-testid="reset-preset-btn"
          >
            Сбросить к пресету
          </button>
        )}
      </div>
      <p className="settings-status" role="status" aria-live="polite" data-testid="theme-status">{statusText ?? ''}</p>
    </section>
  );
}

export default AppearanceSection;
