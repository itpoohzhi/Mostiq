import { type ReactNode } from 'react';
import type { UiAppearance } from '../../api/types';
import { DotMenu } from '../menu/DotMenu';
import { FontSizeKnob } from './FontSizeKnob';
import { SettingsAccordion } from './SettingsAccordion';
import { SpacingKnobs } from './SpacingKnobs';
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
  onSetOverride?: (name: string, val: string | null) => void;
  overridesEnabled?: boolean;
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
  onSetOverride,
  overridesEnabled = true,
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
      <div className="settings-section__head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-1)' }}>
        <h3 id="appearance-heading" className="caption">Внешний вид</h3>
        {onResetToPreset && (
          <DotMenu
            items={[{ id: 'reset-preset', label: 'Сбросить к пресету', disabled: controlsDisabled, onSelect: onResetToPreset }]}
            label="Действия оформления"
            testId="appearance-menu"
            menuTestId="appearance-menu-surface"
          />
        )}
      </div>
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
        {appearance && onSetOverride && overridesEnabled && (
          <>
            <SpacingKnobs
              density={appearance.density}
              overrides={appearance.overrides}
              disabled={controlsDisabled}
              onSetOverride={onSetOverride}
            />
            <FontSizeKnob
              density={appearance.density}
              overrides={appearance.overrides}
              disabled={controlsDisabled}
              onSetOverride={onSetOverride}
            />
          </>
        )}
      </div>
      <p className="settings-status" role="status" aria-live="polite" data-testid="theme-status">{statusText ?? ''}</p>
    </section>
  );
}

export default AppearanceSection;
