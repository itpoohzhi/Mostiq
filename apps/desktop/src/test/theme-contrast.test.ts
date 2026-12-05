import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { applyAppearance, applyTheme } from '../theme';
import { compositeOver, contrastRatio, parseCssColor, relativeLuminance } from '../../../../packages/mostiq-core/src/contrast.js';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THEMES = ['denim.css', 'quartz.css', 'onyx.css', 'sber.css', 'telegram.css'];
// AD-001/AD-006: полупрозрачные rail-слои компонуются поверх rail, а не --bg-page.
const RAIL_BG = new Set(['--rail-hover', '--rail-active']);
const SAFE_HOVER_BG = /var\(--(?:accent-btn-hover|surface-active|rail-hover)\b/;

type CssRule = { selectors: string[]; background: string | null };

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseVars(css: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const m of stripComments(css).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) {
    if (!vars.has(m[1])) vars.set(m[1], m[2].trim());
  }
  return vars;
}

function resolveVar(vars: Map<string, string>, name: string, depth = 0): string {
  if (depth > 4) throw new Error(`Unresolved var chain for ${name}`);
  const raw = vars.get(name);
  if (!raw) throw new Error(`Missing var ${name}`);
  const ref = raw.match(/^var\((--[a-z0-9-]+)\)$/);
  return ref ? resolveVar(vars, ref[1], depth + 1) : raw;
}

function lumOf(vars: Map<string, string>, name: string, baseVar = '--bg-page'): number {
  const raw = resolveVar(vars, name);
  const color = parseCssColor(raw);
  if (!color) throw new Error(`Invalid color for ${name}: ${raw}`);
  const base = name === baseVar ? null : parseCssColor(resolveVar(vars, baseVar));
  const lum = color.a < 1 && base ? compositeOver(color, lumOf(vars, baseVar, baseVar)) : relativeLuminance(color);
  if (lum === null) throw new Error(`Invalid luminance for ${name}`);
  return lum;
}

// Не бросает: отсутствующий токен даёт '' / 0, чтобы red-тест падал по существу, а не по исключению.
function safeResolve(vars: Map<string, string>, name: string): string {
  try { return resolveVar(vars, name); } catch { return ''; }
}

function safeRatio(vars: Map<string, string>, fg: string, bg: string, base: string): number {
  try { return contrastRatio(lumOf(vars, fg, base), lumOf(vars, bg, base)) ?? 0; } catch { return 0; }
}

function hslSaturation({ r, g, b }: { r: number; g: number; b: number }): number {
  const [R, G, B] = [r, g, b].map((c) => c / 255);
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  return max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
}

function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  for (const m of stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const bg = m[2].match(/(?:^|;)\s*(?:background|background-color)\s*:\s*([^;]+)/);
    rules.push({ selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean), background: bg ? bg[1].trim() : null });
  }
  return rules;
}

function specOf(sel: string): number {
  let s = sel.replace(/::[a-z-]+/g, '');
  const ids = (s.match(/#[\w-]+/g) ?? []).length;
  s = s.replace(/#[\w-]+/g, '');
  const attrs = (s.match(/\[[^\]]*\]/g) ?? []).length;
  s = s.replace(/\[[^\]]*\]/g, '');
  const classes = (s.match(/\.[\w-]+/g) ?? []).length;
  s = s.replace(/\.[\w-]+/g, '');
  const pseudo = (s.match(/:[a-z-]+(?:\([^)]*\))?/g) ?? []).length;
  s = s.replace(/:[a-z-]+(?:\([^)]*\))?/g, '');
  const types = (s.match(/(?:^|[\s>+~(])[a-zA-Z][\w-]*/g) ?? []).length;
  return ids * 10000 + (classes + attrs + pseudo) * 100 + types;
}

// Убираем :hover И :not(...) ДО разбиения (иначе ':not(' ломает compound-разбиение).
function coversSelected(sel: string, hov: string): boolean {
  if (!hov.includes(':hover')) return false;
  const h = hov.replace(/:not\([^)]*\)/g, '').replace(/:hover(?![\w-])/g, '').replace(/\s+/g, ' ').trim();
  if (!h) return false;
  return h.split(/[\s>+~]+/).every((c) => c.split(/(?=[.:#[])/).filter(Boolean).every((t) => sel.includes(t)));
}

// Победитель каскада среди hover-правил, покрывающих выбранный элемент: max (spec, порядок).
function hoverWinner(sel: string, rules: CssRule[]): { s: string; bg: string } | null {
  let best: { s: string; bg: string; spec: number; idx: number } | null = null;
  rules.forEach((r, idx) => {
    if (!r.background) return;
    for (const s of r.selectors) {
      const spec = specOf(s);
      if (!coversSelected(sel, s) || spec < specOf(sel)) continue;
      if (!best || spec > best.spec || (spec === best.spec && idx >= best.idx)) best = { s, bg: r.background, spec, idx };
    }
  });
  return best;
}

const HOVER_CASES: { file: string; selected: string; guardBg: string }[] = [
  { file: 'controls.css', selected: '.style-knob__option.is-selected', guardBg: 'var(--accent-btn-hover, var(--accent-hover))' },
  { file: 'controls.css', selected: '.style-knob__option[aria-pressed="true"]', guardBg: 'var(--accent-btn-hover, var(--accent-hover))' },
  { file: 'controls.css', selected: '.style-knob__toggle.is-selected', guardBg: 'var(--surface-active)' },
  { file: 'controls.css', selected: '.theme-select__option[aria-selected="true"]', guardBg: 'var(--surface-active)' },
  { file: 'side-panel.css', selected: '.thread-list .channel-category-toggle', guardBg: 'var(--rail-hover)' },
];

describe('theme tokens and WCAG contrast invariants', () => {
  it('defines workspace splitter & rail-divider tokens in tokens.css with zero hex in styles/side-panel CSS', () => {
    const tokensCss = readFileSync(resolve(SRC_DIR, 'tokens.css'), 'utf8');
    expect(tokensCss).toContain('--rail-divider:');
    expect(tokensCss).toContain('--splitter-hover:');
    expect(tokensCss).toContain('--splitter-active:');
    const stylesCss = readFileSync(resolve(SRC_DIR, 'styles.css'), 'utf8');
    const sideCss = readFileSync(resolve(SRC_DIR, 'side-panel.css'), 'utf8');
    const controlsCss = readFileSync(resolve(SRC_DIR, 'controls.css'), 'utf8');
    expect(stylesCss).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);
    expect(sideCss).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);
    expect(controlsCss).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);
  });

  it('keeps >= 4.5:1 text contrast (incl. settings surfaces, rail hover/active and accent-btn hover) across all 5 themes', () => {
    const pairs: [string, string][] = [
      ['--text-primary', '--surface-primary'],
      ['--text-secondary', '--surface-primary'],
      ['--text-primary', '--surface-secondary'],
      ['--text-primary', '--surface-active'],
      ['--topbar-fg', '--topbar-bg'],
      ['--rail-text', '--rail-bg-top'],
      ['--rail-text-muted', '--rail-bg-top'],
      ['--rail-text', '--rail-hover'],
      ['--rail-text', '--rail-active'],
      ['--accent-text', '--surface-active'],
    ];
    for (const file of THEMES) {
      const vars = parseVars(readFileSync(resolve(SRC_DIR, 'styles/themes', file), 'utf8'));
      for (const [fg, bg] of pairs) {
        const base = RAIL_BG.has(bg) ? '--rail-bg-top' : '--bg-page';
        const ratio = contrastRatio(lumOf(vars, fg, base), lumOf(vars, bg, base)) ?? 0;
        expect(ratio, `${file}: ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      const btnFg = vars.has('--accent-btn-fg') ? '--accent-btn-fg' : '--text-inverse';
      const btnHover = vars.has('--accent-btn-hover') ? '--accent-btn-hover' : '--accent-hover';
      const btnRatio = contrastRatio(lumOf(vars, btnFg), lumOf(vars, btnHover)) ?? 0;
      expect(btnRatio, `${file}: ${btnFg}/${btnHover}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('selected/active buttons keep an explicit :hover guard in controls.css and side-panel.css', () => {
    const rulesByFile = new Map(['controls.css', 'side-panel.css'].map((f) => [f, parseRules(readFileSync(resolve(SRC_DIR, f), 'utf8'))]));
    const all = [...rulesByFile.values()].flat();
    for (const c of HOVER_CASES) {
      const winner = hoverWinner(c.selected, all);
      expect(winner, `${c.file}: нет hover-правила для ${c.selected}`).not.toBeNull();
      const bg = winner ? winner.bg : '';
      const safe = bg === c.guardBg || SAFE_HOVER_BG.test(bg);
      expect(safe, `${c.file}: hover перебивает ${c.selected} (${winner ? winner.s : ''} -> ${bg})`).toBe(true);
    }
  });

  it('hover detector still catches regressions and ignores explicit active-token guards', () => {
    const base: CssRule[] = [
      { selectors: ['.opt.is-selected'], background: 'var(--accent-btn-bg)' },
      { selectors: ['button:hover:not(:disabled)'], background: 'var(--surface-hover)' },
    ];
    // Без явного guard generic button:hover (0,2,1) < .opt.is-selected (0,2,0) — нет перебития.
    expect(hoverWinner('.opt.is-selected', base)).toBeNull();
    // Регрессия: светлый hover той же кнопки с большей специфичностью — детектор обязан поймать.
    const broken = [...base, { selectors: ['.opt.is-selected:hover:not(:disabled)'], background: 'var(--surface-hover)' }];
    const win = hoverWinner('.opt.is-selected', broken);
    expect(win?.bg).toBe('var(--surface-hover)');
    expect(SAFE_HOVER_BG.test(win ? win.bg : '')).toBe(false);
    // Явный выбранный :hover-guard с active-токеном — не перебитие.
    const guarded = [...base, { selectors: ['.opt.is-selected:hover:not(:disabled)'], background: 'var(--accent-btn-hover, var(--accent-hover))' }];
    const okWin = hoverWinner('.opt.is-selected', guarded);
    expect(okWin !== null && SAFE_HOVER_BG.test(okWin.bg)).toBe(true);
    // ':not(' внутри compound не должен ломать распознавание выбранного :hover.
    expect(coversSelected('.opt.is-selected', '.opt.is-selected:hover:not(:disabled)')).toBe(true);
    expect(coversSelected('.opt.is-selected', '.other:hover:not(:disabled)')).toBe(false);
  });

  it('REQ-02 (T-GUI-02.2): --rail-bg is neutral (HSL S <= 0.12), light >= 0.85 / onyx <= 0.05 luminance in all 5 themes', () => {
    for (const file of THEMES) {
      const vars = parseVars(readFileSync(resolve(SRC_DIR, 'styles/themes', file), 'utf8'));
      const color = parseCssColor(safeResolve(vars, '--rail-bg'));
      expect(color, `${file}: --rail-bg не задан или не цвет`).not.toBeNull();
      if (!color) continue;
      expect(hslSaturation(color), `${file}: HSL S(--rail-bg)`).toBeLessThanOrEqual(0.12);
      const lum = relativeLuminance(color) ?? -1;
      if (file === 'onyx.css') expect(lum, `${file}: luminance`).toBeLessThanOrEqual(0.05);
      else expect(lum, `${file}: luminance`).toBeGreaterThanOrEqual(0.85);
    }
  });

  it('REQ-02 (T-GUI-02.3): all rail/wallpaper/bot-badge pairs keep >= 4.5:1 in all 5 themes', () => {
    const pairs: [string, string][] = [
      ['--rail-text', '--rail-bg'], ['--rail-text-muted', '--rail-bg'], ['--rail-text-muted', '--rail-hover'],
      ['--rail-text', '--rail-active'], ['--rail-text-muted', '--rail-active'],
      ['--rail-status-wait', '--rail-bg'], ['--rail-status-done', '--rail-bg'], ['--rail-status-danger', '--rail-bg'],
      ['--rail-status-wait', '--rail-active'], ['--rail-status-done', '--rail-active'], ['--rail-status-danger', '--rail-active'],
      ['--rail-badge-fg', '--rail-badge-bg'], ['--rail-search-placeholder', '--rail-search-bg'],
      ['--rail-text-secondary', '--rail-segment-bg'], ['--rail-text', '--rail-segment-active-bg'],
      ['--text-secondary', '--feed-wallpaper-bg'], ['--badge-bot-fg', '--badge-bot-bg'],
    ];
    for (const file of THEMES) {
      const vars = parseVars(readFileSync(resolve(SRC_DIR, 'styles/themes', file), 'utf8'));
      for (const [fg, bg] of pairs) {
        const base = bg === '--badge-bot-bg' ? '--surface-primary' : '--rail-bg';
        const ratio = safeRatio(vars, fg, bg, base);
        expect(ratio, `${file}: ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('applyAppearance sets dataset.messageLayout with compact_slack default and supports card_top', () => {
    applyTheme('mattermost-denim');
    expect(document.documentElement.dataset.messageLayout).toBe('compact_slack');
    applyAppearance('mattermost-denim', { message_layout: 'card_top' });
    expect(document.documentElement.dataset.messageLayout).toBe('card_top');
    applyAppearance('mattermost-denim', { message_layout: 'invalid' });
    expect(document.documentElement.dataset.messageLayout).toBe('compact_slack');
  });
});
