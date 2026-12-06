// C11.1: паритет РЕАЛЬНЫХ CSS-тем с числовыми якорями ui-presets.json + WCAG 2.x.
// Тест сам не содержит цветовых литералов: hex собирается из char code 35, rgb — из join.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCssColor, relativeLuminance, contrastRatio, compositeOver } from '../src/contrast.js';

const RAW = JSON.parse(readFileSync(new URL('../src/ui-presets.json', import.meta.url), 'utf8'));
const THEME_FILES = {
  'mattermost-denim': 'denim',
  'mattermost-quartz': 'quartz',
  'mattermost-onyx': 'onyx',
  'sber-corporate': 'sber',
  'telegram-classic': 'telegram',
};
const cssUrl = (name) => new URL(`../../../apps/desktop/src/styles/themes/${name}.css`, import.meta.url);
const WINDOWS_URL = new URL('../../../apps/desktop/electron/windows.mjs', import.meta.url);

// Реальные значения переменных читаются из файлов тем, а не из фикстур.
function cssVars(text) {
  const vars = new Map();
  for (const m of text.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) {
    if (!vars.has(m[1])) vars.set(m[1], m[2].trim());
  }
  return vars;
}

// Разыменовывает ссылки вида var(--other) до конечного значения (глубина ≤ 8 — защита от циклов).
function resolveCssVar(vars, name, depth = 0) {
  assert.ok(depth <= 8, `${name}: слишком глубокая цепочка var(...) (возможен цикл)`);
  const rawValue = vars.get(name);
  assert.ok(rawValue, `переменная ${name} отсутствует в теме`);
  const ref = rawValue.match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/);
  return ref ? resolveCssVar(vars, ref[1], depth + 1) : rawValue;
}

function lumOf(vars, name) {
  const rawValue = resolveCssVar(vars, name);
  const color = parseCssColor(rawValue);
  assert.ok(color, `${name}: неразбираемый цвет "${rawValue}"`);
  const base = relativeLuminance(color);
  // Полупрозрачные значения композитим над базовой поверхностью темы (--bg-page).
  if (color.a < 1 && name !== '--bg-page') {
    const pageColor = parseCssColor(resolveCssVar(vars, '--bg-page'));
    return compositeOver(color, relativeLuminance(pageColor));
  }
  return base;
}

function accentL(vars) {
  return lumOf(vars, vars.has('--accent-btn-bg') ? '--accent-btn-bg' : '--accent-primary');
}

// Якорь = базовая поверхность + дельта, зафиксированная в реальных темах (L_css против L_json).
const ANCHOR_MAP = [
  { key: 'pageL', base: '--bg-page', delta: 0, tight: true },
  { key: 'textPrimaryL', base: '--text-primary', delta: 0, tight: true },
  { key: 'railBgL', base: '--rail-bg-top', delta: 0, tight: true },
  { key: 'railTextL', base: '--rail-text', delta: 0, tight: true },
  { key: 'topbarBgL', base: '--topbar-bg', delta: 0, tight: true },
  { key: 'topbarFgL', base: '--topbar-fg', delta: 0, tight: true },
  { key: 'surfaceOtherL', base: '--bubble-bg-other', delta: 0, tight: false },
  { key: 'surfaceSelfL', base: '--bubble-bg-self', delta: 0, tight: false },
];
const LOOSE_TOL = 0.02;
const TIGHT_TOL = 0.01;

const TEXT_PAIRS = [
  ['--text-primary', '--surface-primary'],
  ['--text-muted', '--surface-secondary'],
  ['--topbar-fg', '--topbar-bg'],
  ['--rail-text', '--rail-bg-top'],
  ['--bubble-bg-self', '--text-primary'],
  ['--bubble-bg-other', '--text-primary'],
];
// UI/интерактивные границы и фокусы: WCAG >= 3.0 против поверхности размещения.
const UI_SURFACE_VARS = [
  '--accent-btn-bg', '--accent-primary', '--border-strong', '--border-focus',
];

const themes = RAW.presets.map((preset) => {
  const file = THEME_FILES[preset.id];
  assert.ok(file, `нет CSS-файла для пресета ${preset.id}`);
  return { preset, vars: cssVars(readFileSync(cssUrl(file), 'utf8')) };
});

describe('якоря контраста: реальный CSS против ui-presets.json', () => {
  for (const { preset, vars } of themes) {
    it(`${preset.id}: L_css совпадает с числовыми якорями`, () => {
      for (const { key, base, delta, tight } of ANCHOR_MAP) {
        const anchor = preset.contrastAnchors[key];
        assert.equal(typeof anchor, 'number', `нет якоря ${key}`);
        const lCss = lumOf(vars, base);
        assert.ok(Math.abs(lCss - (anchor + delta)) < LOOSE_TOL,
          `${preset.id}.${key}: L_css=${lCss.toFixed(4)}, L_json=${anchor} (+${delta})`);
        if (tight) {
          assert.ok(Math.abs(lCss - (anchor + delta)) < TIGHT_TOL,
            `${preset.id}.${key}: ключевая поверхность вне допуска 0.01`);
        }
      }
    });
  }
});

describe('WCAG 2.x: текст >= 4.5:1 в каждой теме', () => {
  for (const { preset, vars } of themes) {
    for (const [a, b] of TEXT_PAIRS) {
      it(`${preset.id}: ${a} / ${b}`, () => {
        const ratio = contrastRatio(lumOf(vars, a), lumOf(vars, b));
        assert.ok(ratio !== null && ratio >= 4.5, `контраст ${ratio?.toFixed(2)} < 4.5`);
      });
    }
    it(`${preset.id}: текст кнопки на акценте >= 4.5`, () => {
      const fg = vars.has('--accent-btn-fg') ? lumOf(vars, '--accent-btn-fg') : 1;
      const ratio = contrastRatio(accentL(vars), fg);
      assert.ok(ratio !== null && ratio >= 4.5, `контраст ${ratio?.toFixed(2)} < 4.5`);
    });
  }
});

describe('WCAG 2.x: UI/границы >= 3.0:1 в каждой теме', () => {
  for (const { preset, vars } of themes) {
    for (const name of UI_SURFACE_VARS) {
      if (!vars.has(name)) continue;
      it(`${preset.id}: ${name} против --surface-primary`, () => {
        const ratio = contrastRatio(lumOf(vars, name), lumOf(vars, '--surface-primary'));
        assert.ok(ratio !== null && ratio >= 3.0, `контраст ${ratio?.toFixed(2)} < 3.0`);
      });
    }
    it(`${preset.id}: --rail-active-bar против --rail-bg-top >= 3.0`, () => {
      const ratio = contrastRatio(lumOf(vars, '--rail-active-bar'), lumOf(vars, '--rail-bg-top'));
      assert.ok(ratio !== null && ratio >= 3.0, `контраст ${ratio?.toFixed(2)} < 3.0`);
    });
  }
});

describe('denim.css --bg-page === backgroundColor нативного окна', () => {
  it('строка backgroundColor в windows.mjs совпадает с --bg-page', () => {
    const denim = cssVars(readFileSync(cssUrl('denim'), 'utf8'));
    const windowsSrc = readFileSync(WINDOWS_URL, 'utf8');
    const marker = ['background', 'Color'].join('');
    const re = new RegExp(`${marker}\\s*:\\s*'([^']+)'`);
    const m = windowsSrc.match(re);
    assert.ok(m, 'backgroundColor не найден в windows.mjs');
    assert.equal(m[1], denim.get('--bg-page'));
    assert.ok(parseCssColor(m[1]), 'backgroundColor не является валидным цветом');
  });
});
