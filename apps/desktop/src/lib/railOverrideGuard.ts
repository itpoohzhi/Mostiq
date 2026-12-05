/**
 * Защита rail от «пёстрых» override (ux-contracts §3.1, AD-007).
 * Значение --rail-bg* нейтрально, если выполняется ЛЮБОЙ из двух критериев:
 *  1) chroma (max − min по каналам) ≤ RAIL_MAX_CHROMA (0.04) — ахроматические цвета вблизи белого/чёрного,
 *     где HSL-насыщенность завышена;
 *  2) HSL-насыщенность ≤ RAIL_MAX_SATURATION (0.12).
 */
export const RAIL_MAX_SATURATION = 0.12;
export const RAIL_MAX_CHROMA = 0.04; // ≈10/255 разброса каналов
/** Единая политика нейтральности rail: пороги обоих критериев. */
export const RAIL_NEUTRAL_POLICY = { maxSaturation: RAIL_MAX_SATURATION, maxChroma: RAIL_MAX_CHROMA } as const;

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/;
const RGB_RE = /^rgb\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*\)$/;

function parseRgb(value: string): [number, number, number] | null {
  const hex = HEX_RE.exec(value);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
  }
  const rgb = RGB_RE.exec(value);
  if (!rgb) return null;
  const parts = [rgb[1], rgb[2], rgb[3]].map(Number);
  return parts.some((n) => n > 255) ? null : (parts.map((n) => n / 255) as [number, number, number]);
}

/**
 * true только для разобранного #hex / rgb(), у которого chroma (max − min) ≤ RAIL_MAX_CHROMA (0.04)
 * ИЛИ HSL-насыщенность ≤ RAIL_MAX_SATURATION (0.12); прочее — false.
 */
export function isNeutralRailColor(value: string): boolean {
  const channels = parseRgb(value.trim().toLowerCase());
  if (!channels) return false;
  const max = Math.max(...channels);
  const min = Math.min(...channels);
  const delta = max - min;
  // У почти белого/чёрного HSL S завышена (#f6f7f9 → 0.20), поэтому малый разброс каналов — нейтраль.
  if (delta <= RAIL_MAX_CHROMA) return true;
  const lightness = (max + min) / 2;
  return delta / (1 - Math.abs(2 * lightness - 1)) <= RAIL_MAX_SATURATION;
}

/** Ключи --rail-bg* пропускаются только при нейтральном значении, остальные — всегда. */
export function isRailOverrideAllowed(key: string, value: string): boolean {
  return !key.startsWith('--rail-bg') || isNeutralRailColor(value);
}
