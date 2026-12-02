// AD-004 (REQ-04): доступный комбобокс тем; каждый пункт окрашен токенами своей темы
// через [data-theme-preview] (SSOT: themes/*.css). 0 hex, 0 вложенных <button> (пункты — li role="option").
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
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

function ThemeSwatch() {
  return (
    <span className="theme-select__preview" aria-hidden="true">
      <span className="theme-select__preview-rail" />
      <span className="theme-select__preview-accent" />
    </span>
  );
}

function nextFocusIndex(key: string, index: number, length: number): number | null {
  if (key === 'ArrowDown') return (index + 1) % length;
  if (key === 'ArrowUp') return (index - 1 + length) % length;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return null;
}

/** Выпадающий список тем (aria combobox/listbox) с клавиатурной навигацией. */
export function ThemeSelect({ value, onChange, disabled = false, ['aria-labelledby']: labelledBy }: ThemePresetGridProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLLIElement | null>>([]);
  const length = PRESETS.length;
  const selectedIdx = Math.max(0, PRESETS.findIndex((preset) => preset.id === value));
  const activePreset = PRESETS[selectedIdx];

  useEffect(() => {
    if (!open) return;
    optionRefs.current[selectedIdx]?.focus();
    const onPointerDown = (event: Event) => {
      const root = rootRef.current;
      if (root && event.target instanceof Node && !root.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, selectedIdx]);

  const closeList = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  const selectPreset = (index: number) => { onChange(PRESETS[index].id); closeList(true); };

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      setOpen(true);
    }
  };

  const handleListKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); closeList(true); return; }
    const focusedIdx = optionRefs.current.findIndex((el) => el === document.activeElement);
    const index = focusedIdx >= 0 ? focusedIdx : selectedIdx;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectPreset(index); return; }
    const nextIdx = nextFocusIndex(event.key, index, length);
    if (nextIdx === null) return;
    event.preventDefault();
    optionRefs.current[nextIdx]?.focus();
  };

  return (
    <div className="theme-select" ref={rootRef} data-testid="theme-select">
      <button
        ref={triggerRef}
        type="button"
        className="theme-select__trigger"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls="theme-select-listbox"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : 'Палитра пресета'}
        disabled={disabled}
        data-testid="theme-select-trigger"
        data-theme-preview={activePreset.id}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
      >
        <ThemeSwatch />
        <span className="theme-select__label">{activePreset.label}</span>
        <span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      {open && !disabled && (
        <ul
          id="theme-select-listbox"
          role="listbox"
          aria-label="Палитра пресета"
          aria-labelledby={labelledBy}
          className="theme-select__list theme-preset-grid"
          data-testid="theme-preset-grid"
          onKeyDown={handleListKeyDown}
        >
          {PRESETS.map((preset, index) => {
            const selected = index === selectedIdx;
            return (
              <li
                key={preset.id}
                ref={(el) => { optionRefs.current[index] = el; }}
                role="option"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                data-theme-preview={preset.id}
                data-testid={`theme-option-${preset.id}`}
                className="theme-select__option theme-preset"
                onClick={() => selectPreset(index)}
              >
                <ThemeSwatch />
                <span className="theme-select__label theme-preset__label">{preset.label}</span>
                {preset.badge === 'DERIVED_PROPOSED' && (
                  <span className="theme-preset__badge" aria-label="Предварительная палитра">Предварительная палитра</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export const ThemePresetGrid = ThemeSelect; // алиас прежней сетки пресетов
export default ThemeSelect;
