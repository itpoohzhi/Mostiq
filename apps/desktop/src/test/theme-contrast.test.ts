import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compositeOver, contrastRatio, parseCssColor, relativeLuminance } from '../../../../packages/mostiq-core/src/contrast.js';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const THEMES = ['denim.css', 'quartz.css', 'onyx.css', 'sber.css', 'telegram.css'];

function parseVars(css: string): Map<string, string> {
  const vars = new Map<string, string>();
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of clean.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) {
    if (!vars.has(m[1])) vars.set(m[1], m[2].trim());
  }
  return vars;
}

function lumOf(vars: Map<string, string>, name: string): number {
  let raw = vars.get(name) ?? '';
  const ref = raw.match(/^var\((--[a-z0-9-]+)\)$/);
  if (ref) raw = vars.get(ref[1]) ?? '';
  const color = parseCssColor(raw);
  if (!color) throw new Error(`Invalid color for ${name}: ${raw}`);
  if (color.a < 1 && name !== '--bg-page') {
    const bg = parseCssColor(vars.get('--bg-page') ?? '#ffffff');
    const bgLum = relativeLuminance(bg!);
    if (bgLum === null) throw new Error(`Invalid bg luminance for ${name}`);
    const comp = compositeOver(color, bgLum);
    if (comp === null) throw new Error(`Invalid composite luminance for ${name}`);
    return comp;
  }
  const lum = relativeLuminance(color);
  if (lum === null) throw new Error(`Invalid luminance for ${name}`);
  return lum;
}

describe('theme tokens and WCAG contrast invariants', () => {
  it('defines workspace splitter & rail-divider tokens in tokens.css with zero hex in styles/side-panel CSS', () => {
    const tokensCss = readFileSync(resolve(SRC_DIR, 'tokens.css'), 'utf8');
    expect(tokensCss).toContain('--rail-divider:');
    expect(tokensCss).toContain('--splitter-hover:');
    expect(tokensCss).toContain('--splitter-active:');
    const stylesCss = readFileSync(resolve(SRC_DIR, 'styles.css'), 'utf8');
    const sideCss = readFileSync(resolve(SRC_DIR, 'side-panel.css'), 'utf8');
    expect(stylesCss).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);
    expect(sideCss).not.toMatch(/#[0-9a-fA-F]{3,8}|rgba?\(/);
  });

  it('keeps >= 4.5:1 text contrast across all 5 theme presets', () => {
    const pairs: [string, string][] = [
      ['--text-primary', '--surface-primary'],
      ['--text-secondary', '--surface-primary'],
      ['--topbar-fg', '--topbar-bg'],
      ['--rail-text', '--rail-bg-top'],
    ];
    for (const file of THEMES) {
      const vars = parseVars(readFileSync(resolve(SRC_DIR, 'styles/themes', file), 'utf8'));
      for (const [fg, bg] of pairs) {
        const ratio = contrastRatio(lumOf(vars, fg), lumOf(vars, bg));
        expect(ratio, `${file}: ${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
