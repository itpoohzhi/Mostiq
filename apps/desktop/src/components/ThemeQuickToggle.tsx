import { normalizeTheme, type UiTheme, type UiThemeInput } from '../theme';

export interface ThemeQuickToggleProps {
  theme: UiThemeInput;
  onChange: (theme: UiTheme) => void;
  disabled?: boolean;
  compact?: boolean;
}

const THEME_OPTIONS: ReadonlyArray<{ id: UiTheme; testId: string; label: string }> = [
  { id: 'mattermost-denim', testId: 'theme-toggle-mattermost', label: 'Mattermost' },
  { id: 'sber-corporate', testId: 'theme-toggle-sber', label: 'Сбер' },
];

/** Controlled segmented toggle for switching between supported UI themes. */
export function ThemeQuickToggle({
  theme,
  onChange,
  disabled = false,
  compact = false,
}: ThemeQuickToggleProps) {
  const activeId = normalizeTheme(theme);
  return (
    <div
      className={compact ? 'theme-quick-toggle is-compact' : 'theme-quick-toggle'}
      data-testid="theme-quick-toggle"
      role="group"
      aria-label="Тема интерфейса"
    >
      {THEME_OPTIONS.map((option) => {
        const active = activeId === option.id;
        return (
          <button
            key={option.id}
            type="button"
            className={active ? 'theme-quick-toggle__btn is-active' : 'theme-quick-toggle__btn'}
            data-testid={option.testId}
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
