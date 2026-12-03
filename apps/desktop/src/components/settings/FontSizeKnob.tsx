import type { UiDensity } from '../../api/types';
import { MESSAGE_FONT_SIZE_SPEC, resolveMessageFontSize } from './spacingModel';

export interface FontSizeKnobProps {
  density: UiDensity;
  overrides: Record<string, string>;
  disabled?: boolean;
  onSetOverride: (name: string, val: string | null) => void;
}

export function FontSizeKnob({ density, overrides, disabled = false, onSetOverride }: FontSizeKnobProps) {
  const fontSize = resolveMessageFontSize(density, overrides);
  return (
    <div className="spacing-knobs" data-testid="font-size-knob">
      <label className="spacing-knob-row">
        <span className="spacing-knob-row__label">{MESSAGE_FONT_SIZE_SPEC.label} ({fontSize} px)</span>
        <input
          type="range"
          min={MESSAGE_FONT_SIZE_SPEC.min}
          max={MESSAGE_FONT_SIZE_SPEC.max}
          step={1}
          disabled={disabled}
          value={fontSize}
          aria-label={MESSAGE_FONT_SIZE_SPEC.label}
          data-testid={MESSAGE_FONT_SIZE_SPEC.testId}
          onChange={(e) => {
            const next = Number.parseInt(e.target.value, 10);
            if (Number.isFinite(next)) onSetOverride(MESSAGE_FONT_SIZE_SPEC.key, `${next}px`);
          }}
        />
      </label>
    </div>
  );
}
