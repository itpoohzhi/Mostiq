// Чистая математика WCAG 2.x: разбор CSS-цветов, относительная яркость, контраст.
// Без единого цветового литерала: только числа и формулы.

const CHANNEL_MAX = 255;
const ALPHA_MAX = 1;

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseChannel(raw) {
  if (!isFiniteNumber(raw)) return null;
  if (raw < 0 || raw > CHANNEL_MAX) return null;
  return Math.round(raw);
}

function parseAlpha(raw) {
  if (!isFiniteNumber(raw)) return null;
  if (raw < 0 || raw > ALPHA_MAX) return null;
  return raw;
}

function hexValue(pair) {
  const v = parseInt(pair, 16);
  return Number.isFinite(v) && v >= 0 && v <= CHANNEL_MAX ? v : null;
}

export function parseCssColor(str) {
  if (typeof str !== 'string') return null;
  const s = str.trim();

  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/;
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/;
  const rgb = /^rgb\(\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*\)$/;
  const rgba = /^rgba\(\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*,\s*([0-9]+(?:\.[0-9]+)?)\s*\)$/;

  let m = s.match(hex6);
  if (m) {
    const r = hexValue(m[1]);
    const g = hexValue(m[2]);
    const b = hexValue(m[3]);
    if (r === null || g === null || b === null) return null;
    return { r, g, b, a: 1 };
  }

  m = s.match(hex3);
  if (m) {
    const r = hexValue(m[1] + m[1]);
    const g = hexValue(m[2] + m[2]);
    const b = hexValue(m[3] + m[3]);
    if (r === null || g === null || b === null) return null;
    return { r, g, b, a: 1 };
  }

  m = s.match(rgba);
  if (m) {
    const r = parseChannel(Number(m[1]));
    const g = parseChannel(Number(m[2]));
    const b = parseChannel(Number(m[3]));
    const a = parseAlpha(Number(m[4]));
    if (r === null || g === null || b === null || a === null) return null;
    return { r, g, b, a };
  }

  m = s.match(rgb);
  if (m) {
    const r = parseChannel(Number(m[1]));
    const g = parseChannel(Number(m[2]));
    const b = parseChannel(Number(m[3]));
    if (r === null || g === null || b === null) return null;
    return { r, g, b, a: 1 };
  }

  return null;
}

export function relativeLuminance({ r, g, b }) {
  if (!isFiniteNumber(r) || !isFiniteNumber(g) || !isFiniteNumber(b)) return null;
  if (r < 0 || r > CHANNEL_MAX || g < 0 || g > CHANNEL_MAX || b < 0 || b > CHANNEL_MAX) return null;
  const f = (c) => {
    const s = c / CHANNEL_MAX;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const R = f(r);
  const G = f(g);
  const B = f(b);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

export function contrastRatio(l1, l2) {
  if (!isFiniteNumber(l1) || !isFiniteNumber(l2)) return null;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function meetsRatio(l1, l2, minRatio = 4.5) {
  const ratio = contrastRatio(l1, l2);
  if (ratio === null) return false;
  return ratio >= minRatio;
}

export function compositeOver(fg, bgL) {
  if (!fg || typeof fg !== 'object') return null;
  if (!isFiniteNumber(bgL)) return null;
  const a = fg.a === undefined ? 1 : fg.a;
  if (!isFiniteNumber(a) || a < 0 || a > 1) return null;
  const r = parseChannel(fg.r);
  const g = parseChannel(fg.g);
  const b = parseChannel(fg.b);
  if (r === null || g === null || b === null) return null;
  const lum = relativeLuminance({ r, g, b });
  if (lum === null) return null;
  return lum * a + bgL * (1 - a);
}