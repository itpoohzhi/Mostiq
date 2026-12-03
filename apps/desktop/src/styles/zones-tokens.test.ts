import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(resolve(import.meta.dirname, rel), 'utf8');
const zones = read('zones.css');
const tokens = read('../tokens.css');
const fnRgba = ['rgb', 'a('].join('');

const LIGHT_ZONE_TOKENS = [
  '--zone-hairline: 1px solid var(--border-subtle);',
  `--zone-shadow-left-pane: 2px 0 8px -6px ${fnRgba}20, 28, 34, 0.14);`,
  `--zone-shadow-right-pane: -2px 0 8px -6px ${fnRgba}20, 28, 34, 0.14);`,
  `--zone-shadow-header: 0 2px 6px -4px ${fnRgba}20, 28, 34, 0.16);`,
  `--zone-shadow-composer: 0 -2px 8px -6px ${fnRgba}20, 28, 34, 0.14);`,
];

const LAYOUT_TOKENS = [
  '--composer-font-size: 14px;', '--composer-line-height: 1.45;',
  '--composer-lines: 5;', '--composer-lines-compact: 3;',
  '--composer-min-h: 112px;', '--composer-max-h: 320px;',
  '--micro-icon: 12px;', '--micro-hit: 24px;',
  '--quick-react-btn: 28px;', '--quick-react-glyph: 18px;',
  '--quick-react-gap: 4px;', '--menu-viewport-pad: 8px;',
  '--menu-max-h-ratio: 0.7;',
];

describe('zone tokens', () => {
  it('defines layout tokens and base light shadows', () => {
    for (const token of LAYOUT_TOKENS) expect(zones).toContain(token);
    for (const token of LIGHT_ZONE_TOKENS) expect(tokens).toContain(token);
  });

  it('defines identical light overrides in every light theme', () => {
    for (const theme of ['denim', 'quartz', 'sber', 'telegram']) {
      const css = read(`themes/${theme}.css`);
      for (const token of LIGHT_ZONE_TOKENS) expect(css).toContain(token);
    }
  });

  it('defines the dark onyx overrides', () => {
    const onyx = read('themes/onyx.css');
    for (const token of [
      `--zone-hairline: 1px solid ${fnRgba}235, 237, 240, 0.16);`,
      `--zone-shadow-left-pane: 2px 0 10px -5px ${fnRgba}0, 0, 0, 0.42);`,
      `--zone-shadow-right-pane: -2px 0 10px -5px ${fnRgba}0, 0, 0, 0.42);`,
      `--zone-shadow-header: 0 2px 8px -3px ${fnRgba}0, 0, 0, 0.46);`,
      `--zone-shadow-composer: 0 -2px 10px -5px ${fnRgba}0, 0, 0, 0.42);`,
    ]) expect(onyx).toContain(token);
  });
});
