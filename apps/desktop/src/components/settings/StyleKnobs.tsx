import { type ReactNode } from 'react';
import type { UiAppearance, WallpaperMode } from '../../api/types';
import { OverrideEditor } from './OverrideEditor';

export interface StyleKnobsProps {
  appearance: UiAppearance;
  onChange: (patch: Partial<UiAppearance>) => void;
  disabled?: boolean;
  saving?: boolean;
  errorText?: string | null;
  overridesEnabled?: boolean;
  onSetOverride?: (name: string, value: string | null) => void | Promise<void>;
  overridesSlot?: ReactNode;
  spacingSlot?: ReactNode;
}

type ChoiceField = 'sidebar_mode' | 'feed_style' | 'density' | 'bubble_radius';
interface Choice<T> { value: T; label: string }
interface ChoiceGroupProps<K extends ChoiceField> {
  field: K;
  label: string;
  testId: string;
  value: UiAppearance[K];
  options: readonly Choice<UiAppearance[K]>[];
  disabled: boolean;
  onChange: (patch: Partial<UiAppearance>) => void;
}

function ChoiceGroup<K extends ChoiceField>({ field, label, testId, value, options, disabled, onChange }: ChoiceGroupProps<K>) {
  return (
    <fieldset className="style-knob" disabled={disabled}>
      <legend className="style-knob__label">{label}</legend>
      <div className="style-knob__options" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className={value === option.value ? 'style-knob__option is-selected' : 'style-knob__option'}
            aria-pressed={value === option.value}
            data-testid={`knob-${testId}-${option.value}`}
            onClick={() => onChange({ [field]: option.value } as Partial<UiAppearance>)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const SIDEBAR_OPTIONS: readonly Choice<UiAppearance['sidebar_mode']>[] = [
  { value: 'compact', label: 'Компактное' },
  { value: 'normal', label: 'Нормальное' },
  { value: 'wide', label: 'Широкое' },
];
const FEED_OPTIONS: readonly Choice<UiAppearance['feed_style']>[] = [
  { value: 'bubbles', label: 'Пузыри чата' },
  { value: 'list', label: 'Лента Mattermost' },
];
const DENSITY_OPTIONS: readonly Choice<UiAppearance['density']>[] = [
  { value: 'compact', label: 'Компактная' },
  { value: 'cozy', label: 'Обычная' },
  { value: 'roomy', label: 'Свободная' },
];
const RADIUS_OPTIONS: readonly Choice<UiAppearance['bubble_radius']>[] = [
  { value: 'sharp', label: 'Острые 4px' },
  { value: 'soft', label: 'Мягкие 8px' },
  { value: 'round', label: 'Круглые 12px' },
];
const LAYOUT_OPTIONS: readonly Choice<NonNullable<UiAppearance['message_layout']>>[] = [
  { value: 'compact_slack', label: 'Компактный (Slack)' },
  { value: 'card_top', label: 'Карточка (аватар сверху)' },
];

const WALLPAPER_OPTIONS: readonly Choice<WallpaperMode>[] = [
  { value: 'gray', label: 'Серый пастельный спектр' },
  { value: 'theme', label: 'Пастель темы' },
  { value: 'sage', label: 'Пастельно-шалфейный' },
  { value: 'sand', label: 'Пастельно-песочный' },
  { value: 'lavender', label: 'Пастельно-лавандовый' },
  { value: 'sky', label: 'Пастельно-небесный' },
  { value: 'off', label: 'Без рисунка' },
];

/** Appearance controls backed by the v2 UI settings contract. */
export function StyleKnobs({
  appearance, onChange, disabled = false, saving = false, errorText = null,
  overridesEnabled = true, onSetOverride, overridesSlot = null, spacingSlot = null,
}: StyleKnobsProps) {
  const highContrast = appearance.contrast === 'high';
  return (
    <div className="style-knobs" data-testid="style-knobs">
      <ChoiceGroup field="sidebar_mode" label="Вид бокового меню" testId="sidebar" value={appearance.sidebar_mode} options={SIDEBAR_OPTIONS} disabled={disabled} onChange={onChange} />
      <ChoiceGroup field="feed_style" label="Вид переписки" testId="feed" value={appearance.feed_style} options={FEED_OPTIONS} disabled={disabled} onChange={onChange} />
      <ChoiceGroup field="density" label="Плотность" testId="density" value={appearance.density} options={DENSITY_OPTIONS} disabled={disabled} onChange={onChange} />
      {spacingSlot}
      <ChoiceGroup field="bubble_radius" label="Скругление пузырей" testId="radius" value={appearance.bubble_radius} options={RADIUS_OPTIONS} disabled={disabled} onChange={onChange} />
      <fieldset className="style-knob" disabled={disabled}>
        <legend className="style-knob__label">Раскладка сообщений</legend>
        <div className="style-knob__options" role="group" aria-label="Раскладка сообщений">
          {LAYOUT_OPTIONS.map((option) => {
            const active = (appearance.message_layout ?? 'compact_slack') === option.value;
            return (
              <button
                key={option.value}
                type="button"
                className={active ? 'style-knob__option is-selected' : 'style-knob__option'}
                aria-pressed={active}
                data-testid={`knob-message-layout-${option.value}`}
                onClick={() => onChange({ message_layout: option.value })}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </fieldset>
      <label className="style-knob">
        <span className="style-knob__label">Обои ленты</span>
        <select
          className="style-knob__select"
          value={appearance.wallpaper_mode ?? 'gray'}
          disabled={disabled}
          aria-label="Обои ленты"
          data-testid="knob-wallpaper-mode"
          onChange={(event) => onChange({ wallpaper_mode: event.target.value as WallpaperMode })}
        >
          {WALLPAPER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      <label className="style-knob__toggle">
        <input
          type="checkbox"
          checked={appearance.bot_collapse ?? true}
          disabled={disabled}
          data-testid="knob-bot-collapse"
          onChange={(event) => onChange({ bot_collapse: event.target.checked })}
        />
        Схлопывать подряд идущие сообщения бота
      </label>
      <label className="style-knob__toggle">
        <input
          type="checkbox"
          checked={appearance.bubble_tails}
          disabled={disabled}
          data-testid="knob-bubble-tails"
          onChange={(event) => onChange({ bubble_tails: event.target.checked })}
        />
        Хвостики сообщений
      </label>
      <label className={highContrast ? 'style-knob__toggle is-selected' : 'style-knob__toggle'}>
        <input
          type="checkbox"
          checked={highContrast}
          disabled={disabled}
          data-testid="knob-contrast-high"
          onChange={(event) => onChange({ contrast: event.target.checked ? 'high' : 'normal' })}
        />
        Повышенный контраст
      </label>
      {onSetOverride ? (
        <OverrideEditor
          overrides={appearance.overrides}
          onSetOverride={onSetOverride}
          overridesEnabled={overridesEnabled}
          disabled={disabled}
          saving={saving}
          errorText={errorText}
        />
      ) : overridesSlot}
    </div>
  );
}

export default StyleKnobs;
