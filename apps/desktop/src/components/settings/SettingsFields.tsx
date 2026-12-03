import type { ReactNode } from 'react';

export function CheckField({
  label,
  ariaLabel,
  checked,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="field-inline">
      <input type="checkbox" aria-label={ariaLabel} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function TextField({
  label,
  ariaLabel,
  value,
  onChange,
  type,
  min,
  list,
  placeholder,
  disabled,
  children,
}: {
  label: string;
  ariaLabel: string;
  value: string | number;
  onChange: (value: string) => void;
  type?: string;
  min?: number;
  list?: string;
  placeholder?: string;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <label className="field">
      {label}
      <input
        type={type}
        min={min}
        list={list}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {children}
    </label>
  );
}
