import { useEffect, useState } from 'react';
import uiPresets from '../../../../../packages/mostiq-core/src/ui-presets.json';

export interface OverrideEditorProps {
  overrides: Record<string, string>;
  onSetOverride: (name: string, value: string | null) => void | Promise<void>;
  overridesEnabled?: boolean;
  disabled?: boolean;
  saving?: boolean;
  errorText?: string | null;
}

interface OverrideField { name: string; label: string; min?: number; max?: number }
interface RowProps {
  field: OverrideField;
  value: string;
  disabled: boolean;
  onSetOverride: OverrideEditorProps['onSetOverride'];
}

const COLOR_LABELS: Record<string, string> = {
  '--accent-primary': 'Основной акцент', '--accent-hover': 'Акцент при наведении',
  '--text-link': 'Цвет ссылок', '--bubble-bg-self': 'Фон своих сообщений',
  '--bubble-bg-other': 'Фон чужих сообщений', '--rail-bg': 'Фон бокового меню',
};
const LENGTH_LABELS: Record<string, string> = {
  '--sidebar-w': 'Ширина бокового меню', '--sidebar-row-h': 'Высота строки меню',
  '--bubble-radius': 'Скругление пузырей', '--feed-max-w': 'Ширина ленты',
  '--radius-card': 'Скругление карточек', '--sidebar-pad-x': 'Отступы бокового меню',
};
const ranges = uiPresets.overrideWhitelist.lengths as Record<string, number[]>;
const FIELDS: OverrideField[] = [
  ...uiPresets.overrideWhitelist.colors.map((name) => ({ name, label: COLOR_LABELS[name] ?? name })),
  ...Object.entries(ranges).map(([name, range]) => ({
    name, label: LENGTH_LABELS[name] ?? name, min: range[0], max: range[1],
  })),
];

function hintFor(message: string | null): string | null {
  if (message?.includes('OVERRIDE_CONTRAST_LOW')) return 'Выберите цвет с контрастом не ниже 4,5:1 к тексту и фону активной темы.';
  if (message?.includes('OVERRIDE_VALUE_INVALID')) return 'Проверьте CSS-цвет или укажите целый размер в px внутри показанного диапазона.';
  if (message?.includes('SETTING_SECRET_FORBIDDEN')) return 'Уберите секретные данные и служебные маркеры: настройки оформления не предназначены для их хранения.';
  return message ? 'Исправьте значение по сообщению выше; пустое поле возвращает значение пресета.' : null;
}

const draftValue = (field: OverrideField, value: string) => field.min === undefined ? value : value.replace(/px$/, '');

function OverrideRow({ field, value, disabled, onSetOverride }: RowProps) {
  const { name, label, min, max } = field;
  const [draft, setDraft] = useState(() => draftValue(field, value));
  const [error, setError] = useState<string | null>(null);
  const id = `override-${name.slice(2)}`;
  useEffect(() => { setDraft(draftValue(field, value)); }, [field, value]);

  const save = async (raw: string) => {
    const normalized = raw.trim();
    let next = normalized;
    if (min !== undefined && max !== undefined && normalized) {
      const amount = Number(normalized);
      if (!/^\d{1,3}$/.test(normalized) || amount < min || amount > max) {
        setError(`OVERRIDE_VALUE_INVALID: ${label}: допустимо целое значение ${min}–${max}px`);
        return;
      }
      next = `${amount}px`;
    }
    if (next === value || (!next && !value)) { setError(null); return; }
    try {
      setError(null);
      await onSetOverride(name, next || null);
      if (!next) setDraft('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const hint = hintFor(error);
  return (
    <div className="override-row">
      <label htmlFor={id}>{label} <code>{name}</code></label>
      <div className="override-row__controls">
        <input
          id={id} name={name} type={min === undefined ? 'text' : 'number'} value={draft}
          min={min} max={max} step={min === undefined ? undefined : 1} maxLength={min === undefined ? 64 : undefined}
          disabled={disabled} autoComplete="off" spellCheck={false} data-testid={`${id}-input`}
          aria-invalid={Boolean(error)} aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
          onChange={(event) => setDraft(event.target.value)} onBlur={() => void save(draft)}
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
        />
        <button type="button" disabled={disabled || !value} data-testid={`${id}-reset`} onClick={() => void save('')}>
          Сбросить
        </button>
      </div>
      <small id={`${id}-help`}>{min !== undefined ? `${min}–${max}px` : 'CSS-цвет; контраст проверяется ядром'}</small>
      {error && <p id={`${id}-error`} className="settings-error" role="alert">{error}{hint ? ` ${hint}` : ''}</p>}
    </div>
  );
}

/** Whitelisted CSS overrides; disabled capability removes the whole layer. */
export function OverrideEditor({
  overrides, onSetOverride, overridesEnabled = true, disabled = false, saving = false, errorText = null,
}: OverrideEditorProps) {
  if (!overridesEnabled) return null;
  const hint = hintFor(errorText);
  return (
    <fieldset className="override-editor" disabled={disabled || saving} data-testid="override-editor">
      <legend>Тонкая настройка темы</legend>
      <p className="settings-hint">Изменения применяются после потери фокуса или Enter. Пустое поле возвращает значение пресета.</p>
      {FIELDS.map((field) => (
        <OverrideRow key={field.name} field={field} value={overrides[field.name] ?? ''}
          disabled={disabled || saving} onSetOverride={onSetOverride} />
      ))}
      {errorText && <p className="settings-error" role="alert" data-testid="override-error">{errorText}{hint ? ` ${hint}` : ''}</p>}
    </fieldset>
  );
}

export default OverrideEditor;
