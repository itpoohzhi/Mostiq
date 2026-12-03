import { useEffect, useState } from 'react';
import type { UiDensity } from '../../api/types';
import {
  resolveSpacingValues, SPACING_SPECS, validateSpacingInvariant, type SpacingSpec,
} from './spacingModel';

export interface SpacingKnobsProps {
  density: UiDensity;
  overrides: Record<string, string>;
  disabled?: boolean;
  onSetOverride: (name: string, val: string | null) => void;
}

export function SpacingKnobs({ density, overrides, disabled = false, onSetOverride }: SpacingKnobsProps) {
  const [values, setValues] = useState<Record<SpacingSpec['key'], number>>(() =>
    resolveSpacingValues(density, overrides),
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setValues(resolveSpacingValues(density, overrides));
    setError(null);
  }, [density, overrides]);

  const handleChange = (key: SpacingSpec['key'], raw: string) => {
    const parsed = Number.parseInt(raw, 10);
    const next = { ...values, [key]: Number.isFinite(parsed) ? parsed : 0 };
    setValues(next);
    const invErr = validateSpacingInvariant(next);
    if (invErr) {
      setError(invErr);
      return;
    }
    setError(null);
    onSetOverride(key, `${next[key]}px`);
  };

  return (
    <div className="spacing-knobs" data-testid="spacing-knobs">
      {SPACING_SPECS.map((spec) => (
        <label key={spec.key} className="spacing-knob-row">
          <span className="spacing-knob-row__label">{spec.label} ({values[spec.key]} px)</span>
          <input
            type="range"
            min={spec.min}
            max={spec.max}
            step={1}
            disabled={disabled}
            value={values[spec.key]}
            aria-label={spec.label}
            data-testid={spec.testId}
            onChange={(e) => handleChange(spec.key, e.target.value)}
          />
        </label>
      ))}
      {error && (
        <p className="settings-error" role="alert" data-testid="spacing-error">
          {error}
        </p>
      )}
    </div>
  );
}
