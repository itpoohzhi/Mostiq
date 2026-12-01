import type { UiTheme } from '../theme';

export interface ThemeQuickToggleProps {
  theme: UiTheme;
  onChange: (theme: UiTheme) => void;
  disabled?: boolean;
  compact?: boolean;
}

const THEME_OPTIONS: ReadonlyArray<{ id: UiTheme; label: string }> = [
  { id: 'mattermost', label: 'Mattermost' },
  { id: 'sber', label: 'Сбер' },
];

/** Controlled segmented toggle for switching between supported UI themes. */
export function ThemeQuickToggle({
  theme,
  onChange,
  disabled = false,
  compact = false,
}: ThemeQuickToggleProps) {
  return (
    <div
      className={compact ? 'theme-quick-toggle is-compact' : 'theme-quick-toggle'}
      data-testid="theme-quick-toggle"
      role="group"
      aria-label="Тема интерфейса"
    >
      {THEME_OPTIONS.map((option) => {
        const active = theme === option.id;
        return (
          <button
            key={option.id}
            type="button"
            className={active ? 'theme-quick-toggle__btn is-active' : 'theme-quick-toggle__btn'}
            data-testid={`theme-toggle-${option.id}`}
            aria-pressed={active}
            aria-label={option.label}
            disabled={disabled}
            onClick={() => onChange(option.id)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
