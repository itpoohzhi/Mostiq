import { useRef, type KeyboardEvent } from 'react';
import { normalizeTheme, type UiTheme, type UiThemeInput } from '../theme';

export interface AppearanceSectionProps {
  theme: UiThemeInput;
  onChange: (theme: UiTheme) => void;
  statusText?: string | null;
  disabled?: boolean;
}

interface ThemeCardOption {
  id: UiTheme;
  testId: string;
  title: string;
  description: string;
  swatches: readonly [string, string, string];
}

const THEME_CARDS: readonly ThemeCardOption[] = [
  {
    id: 'mattermost-denim',
    testId: 'theme-option-mattermost',
    title: 'Mattermost (Denim)',
    description: 'Классический тёмно-синий сайдбар и светлая лента',
    swatches: ['theme-swatch--mm-rail', 'theme-swatch--mm-surface', 'theme-swatch--mm-accent'],
  },
  {
    id: 'sber-corporate',
    testId: 'theme-option-sber',
    title: 'Сбер (корпоративная)',
    description: 'Светло-зелёный рельс и корпоративная палитра WebAccess / GigaRC',
    swatches: ['theme-swatch--sber-rail', 'theme-swatch--sber-surface', 'theme-swatch--sber-accent'],
  },
];

function getNextThemeIndex(key: string, index: number, length: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % length;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + length) % length;
  return null;
}

interface CardProps {
  option: ThemeCardOption;
  checked: boolean;
  disabled: boolean;
  cardRef: (el: HTMLButtonElement | null) => void;
  onSelect: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
}

function ThemeOptionCard({ option, checked, disabled, cardRef, onSelect, onKeyDown }: CardProps) {
  return (
    <button
      ref={cardRef}
      type="button"
      role="radio"
      aria-checked={checked}
      tabIndex={checked ? 0 : -1}
      disabled={disabled}
      data-testid={option.testId}
      className={checked ? 'theme-card is-selected' : 'theme-card'}
      onClick={onSelect}
      onKeyDown={onKeyDown}
    >
      <span className="theme-card__swatches" aria-hidden="true">
        {option.swatches.map((cls) => <span key={cls} className={`theme-swatch ${cls}`} />)}
      </span>
      <span className="theme-card__body">
        <span className="theme-card__title">{option.title}</span>
        <span className="theme-card__desc">{option.description}</span>
      </span>
    </button>
  );
}

/** Settings section for selecting and previewing the desktop UI theme. */
export function AppearanceSection({ theme, onChange, statusText = null, disabled = false }: AppearanceSectionProps) {
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeId = normalizeTheme(theme);

  const handleKeyDown = (index: number, optionId: UiTheme, e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onChange(optionId);
      return;
    }
    const nextIdx = getNextThemeIndex(e.key, index, THEME_CARDS.length);
    if (nextIdx === null) return;
    e.preventDefault();
    onChange(THEME_CARDS[nextIdx].id);
    cardRefs.current[nextIdx]?.focus();
  };

  return (
    <section className="settings-section" data-testid="appearance-settings" aria-labelledby="appearance-heading">
      <h3 id="appearance-heading" className="caption">Внешний вид</h3>
      <div className="theme-radiogroup" role="radiogroup" aria-label="Тема оформления">
        {THEME_CARDS.map((option, index) => (
          <ThemeOptionCard
            key={option.id}
            option={option}
            checked={activeId === option.id}
            disabled={disabled}
            cardRef={(el) => { cardRefs.current[index] = el; }}
            onSelect={() => onChange(option.id)}
            onKeyDown={(e) => handleKeyDown(index, option.id, e)}
          />
        ))}
      </div>
      <p className="settings-status" role="status" aria-live="polite" data-testid="theme-status">{statusText ?? ''}</p>
    </section>
  );
}

export default AppearanceSection;
