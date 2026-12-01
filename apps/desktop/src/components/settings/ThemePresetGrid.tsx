import { useRef, type KeyboardEvent } from 'react';
import uiPresets from '../../../../../packages/mostiq-core/src/ui-presets.json';

export interface ThemePresetGridProps {
  value: string;
  onChange: (presetId: string) => void;
  disabled?: boolean;
  'aria-labelledby'?: string;
}

interface PresetOption {
  id: string;
  label: string;
  badge: string | null;
}

const PRESETS: readonly PresetOption[] = (uiPresets.presets as PresetOption[]).slice(0, 5);

function getNextIndex(key: string, index: number, length: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % length;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + length) % length;
  return null;
}

export function ThemePresetGrid({ value, onChange, disabled = false, ['aria-labelledby']: labelledBy }: ThemePresetGridProps) {
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const length = PRESETS.length;

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onChange(PRESETS[index].id);
      return;
    }
    if (e.key === 'Home') {
      e.preventDefault();
      onChange(PRESETS[0].id);
      optionRefs.current[0]?.focus();
      return;
    }
    if (e.key === 'End') {
      e.preventDefault();
      onChange(PRESETS[length - 1].id);
      optionRefs.current[length - 1]?.focus();
      return;
    }
    const nextIdx = getNextIndex(e.key, index, length);
    if (nextIdx === null) return;
    e.preventDefault();
    onChange(PRESETS[nextIdx].id);
    optionRefs.current[nextIdx]?.focus();
  };

  return (
    <div
      className="theme-preset-grid"
      role="radiogroup"
      aria-label="Палитра пресета"
      aria-labelledby={labelledBy}
      data-testid="theme-preset-grid"
    >
      {PRESETS.map((preset, index) => {
        const checked = value === preset.id;
        return (
          <button
            ref={(el) => { optionRefs.current[index] = el; }}
            key={preset.id}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            data-testid={`theme-option-${preset.id}`}
            className={checked ? 'theme-preset is-selected' : 'theme-preset'}
            onClick={() => onChange(preset.id)}
            onKeyDown={(e) => handleKeyDown(index, e)}
          >
            <span className="theme-preset__label">{preset.label}</span>
            {preset.badge === 'DERIVED_PROPOSED' && (
              <span className="theme-preset__badge" aria-label="Предварительная палитра">Предварительная палитра</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export default ThemePresetGrid;