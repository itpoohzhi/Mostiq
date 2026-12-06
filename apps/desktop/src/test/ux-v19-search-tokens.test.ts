// UX-v19 REQ-07: нетемная янтарная подсветка (WCAG AAA) во всех 5 темах, CSS карточки без сырых цветов, лимиты LOC.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(resolve(SRC, rel), 'utf8');
const loc = (text: string) => text.replace(/\n$/, '').split('\n').length;

const THEMES: Record<string, { bg: string; fg: string; border: string }> = {
  telegram: { bg: '#FFE8A3', fg: '#5C3A00', border: '#B07800' },
  quartz: { bg: '#FFE38F', fg: '#5C3A00', border: '#B07800' },
  sber: { bg: '#FFD9A8', fg: '#6B3500', border: '#B86A00' },
  onyx: { bg: '#4A3500', fg: '#FFD666', border: '#C89020' },
  denim: { bg: '#FFE6A8', fg: '#5C3A00', border: '#B07800' },
};

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const token = (css: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css)?.[1];

describe('--search-mark-* токены в 5 темах', () => {
  for (const [theme, want] of Object.entries(THEMES)) {
    it(`${theme}: точные значения и контраст текста ≥ 7:1 (AAA)`, () => {
      const css = read(`styles/themes/${theme}.css`);
      expect(token(css, 'search-mark-bg')?.toUpperCase()).toBe(want.bg);
      expect(token(css, 'search-mark-fg')?.toUpperCase()).toBe(want.fg);
      expect(token(css, 'search-mark-border')?.toUpperCase()).toBe(want.border);
      expect(contrast(want.bg, want.fg)).toBeGreaterThanOrEqual(7);
      // Рамка-подчёркивание остаётся заметной на фоне подсветки (≈ 3:1; запас на округление).
      expect(contrast(want.bg, want.border)).toBeGreaterThanOrEqual(2.8);
    });
  }

  it('токены объявлены ровно один раз в каждой теме', () => {
    for (const theme of Object.keys(THEMES)) {
      const css = read(`styles/themes/${theme}.css`);
      for (const name of ['bg', 'fg', 'border']) expect(css.match(new RegExp(`--search-mark-${name}:`, 'g'))).toHaveLength(1);
    }
  });
});

describe('search*.css', () => {
  const FILES = ['styles/search.css', 'styles/search-card.css', 'styles/search-llm.css'];

  it('нет сырых #hex / rgb() / rgba() — только токены', () => {
    for (const file of FILES) expect(read(file), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });

  it('подсветка использует --search-mark-*, а не акцент темы', () => {
    const css = read('styles/search.css');
    const rule = /mark\.search-mark[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('background: var(--search-mark-bg)');
    expect(rule).toContain('color: var(--search-mark-fg)');
    expect(rule).toContain('box-shadow: inset 0 -2px 0 var(--search-mark-border)');
    expect(rule).toMatch(/font-weight:\s*600/);
    expect(rule).not.toMatch(/accent/);
  });

  it('карточка группы приподнята, заголовок высококонтрастный, сниппет до 4 строк', () => {
    const css = read('styles/search.css');
    const card = /\.search-group-card\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(card).toContain('background: var(--surface-raised)');
    expect(card).toContain('border: 1px solid var(--border-default)');
    expect(card).toContain('border-radius: var(--radius-card)');
    expect(card).toContain('padding: 12px 14px');
    expect(css).toMatch(/\.search-results\s*\{[^}]*gap:\s*12px/);
    expect(css).toMatch(/\.search-group h3\s*\{[^}]*color:\s*var\(--text-primary\)/);
    expect(/\.search-group-title\s*\{([^}]*)\}/.exec(css)?.[1]).toContain('color: var(--text-primary)');
    expect(css).toMatch(/\.search-group-card ul > li \+ li\s*\{[^}]*border-top/);
    const snippet = /\.search-hit-snippet\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(snippet).toContain('-webkit-line-clamp: 4');
    expect(snippet).toContain('line-height: 1.48');
    expect(/\.search-place-badge\s*\{([^}]*)\}/.exec(css)?.[1]).not.toMatch(/accent/);
  });

  it('строка llm_reason: вторичный цвет, 2 строки, без курсива', () => {
    const rule = /\.search-hit__llm-reason\s*\{([^}]*)\}/.exec(read('styles/search-card.css'))?.[1] ?? '';
    expect(rule).toContain('color: var(--text-secondary)');
    expect(rule).toContain('-webkit-line-clamp: 2');
    expect(rule).toContain('font-style: normal');
  });

  it('лимиты LOC (общий 300; search-card/search-llm — храповик UX-v18 ≤ 150)', () => {
    for (const file of FILES) expect(loc(read(file)), file).toBeLessThanOrEqual(300);
    expect(loc(read('styles/search-card.css'))).toBeLessThanOrEqual(150);
    expect(loc(read('styles/search-llm.css'))).toBeLessThanOrEqual(150);
    for (const theme of Object.keys(THEMES)) expect(loc(read(`styles/themes/${theme}.css`))).toBeLessThanOrEqual(300);
  });
});
