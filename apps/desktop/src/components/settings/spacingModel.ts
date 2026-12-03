import type { UiDensity } from '../../api/types';

export interface SpacingSpec {
  key: '--feed-gap' | '--group-gap' | '--bubble-pad-y' | '--bubble-pad-x';
  testId: string;
  label: string;
  min: number;
  max: number;
}

export const SPACING_SPECS: readonly SpacingSpec[] = Object.freeze([
  { key: '--feed-gap', testId: 'spacing-feed-gap', label: 'Между группами', min: 0, max: 40 },
  { key: '--group-gap', testId: 'spacing-group-gap', label: 'Внутри группы', min: 0, max: 16 },
  { key: '--bubble-pad-y', testId: 'spacing-bubble-pad-y', label: 'Отступ внутри ↕', min: 2, max: 20 },
  { key: '--bubble-pad-x', testId: 'spacing-bubble-pad-x', label: 'Отступ внутри ↔', min: 4, max: 28 },
]);

export const DENSITY_DEFAULT_SPACING: Readonly<Record<UiDensity, Record<SpacingSpec['key'], number>>> = Object.freeze({
  compact: { '--feed-gap': 10, '--group-gap': 2, '--bubble-pad-y': 3, '--bubble-pad-x': 7 },
  cozy: { '--feed-gap': 18, '--group-gap': 4, '--bubble-pad-y': 5, '--bubble-pad-x': 9 },
  roomy: { '--feed-gap': 30, '--group-gap': 8, '--bubble-pad-y': 8, '--bubble-pad-x': 12 },
});

export const MESSAGE_FONT_SIZE_SPEC = Object.freeze({
  key: '--message-font-size',
  testId: 'font-size-slider',
  label: 'Размер текста сообщений',
  min: 12,
  max: 22,
});

const DENSITY_DEFAULT_FONT_SIZE: Readonly<Record<UiDensity, number>> = Object.freeze({
  compact: 14,
  cozy: 15,
  roomy: 16,
});

export function resolveMessageFontSize(density: UiDensity, overrides: Record<string, string> = {}): number {
  const raw = overrides[MESSAGE_FONT_SIZE_SPEC.key];
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= MESSAGE_FONT_SIZE_SPEC.min && parsed <= MESSAGE_FONT_SIZE_SPEC.max) {
    return parsed;
  }
  return DENSITY_DEFAULT_FONT_SIZE[density] ?? DENSITY_DEFAULT_FONT_SIZE.cozy;
}

export function resolveSpacingValues(density: UiDensity, overrides: Record<string, string> = {}) {
  const defaults = DENSITY_DEFAULT_SPACING[density] ?? DENSITY_DEFAULT_SPACING.cozy;
  const parsePx = (raw: string | undefined, fb: number) => {
    const n = raw ? Number.parseInt(raw, 10) : NaN;
    return Number.isFinite(n) ? n : fb;
  };
  return {
    '--feed-gap': parsePx(overrides['--feed-gap'], defaults['--feed-gap']),
    '--group-gap': parsePx(overrides['--group-gap'], defaults['--group-gap']),
    '--bubble-pad-y': parsePx(overrides['--bubble-pad-y'], defaults['--bubble-pad-y']),
    '--bubble-pad-x': parsePx(overrides['--bubble-pad-x'], defaults['--bubble-pad-x']),
  };
}

export function validateSpacingInvariant(values: Record<SpacingSpec['key'], number>): string | null {
  for (const spec of SPACING_SPECS) {
    const val = values[spec.key];
    if (!Number.isInteger(val) || val < spec.min || val > spec.max) {
      return `${spec.label}: допустимо ${spec.min}..${spec.max} px`;
    }
  }
  if (values['--group-gap'] > values['--feed-gap'] - 4) {
    return 'Внутри группы должно быть минимум на 4 px плотнее, чем между группами';
  }
  return null;
}
