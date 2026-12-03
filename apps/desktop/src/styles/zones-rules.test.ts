import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const zones = readFileSync(resolve(import.meta.dirname, 'zones.css'), 'utf8');
const main = readFileSync(resolve(import.meta.dirname, '../main.tsx'), 'utf8');
const compact = zones.replace(/\s+/g, ' ');

describe('zones.css rules', () => {
  it('stays within the LOC budget and contains no color literals', () => {
    expect(zones.trimEnd().split('\n').length).toBeLessThanOrEqual(55);
    expect(zones).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(zones).not.toMatch(/\brgba?\(/i);
  });

  it('defines hairlines, scrolled-header shadows, and composer/card shadows', () => {
    expect(compact).toContain('.thread-list { border-right: var(--zone-hairline); box-shadow: var(--zone-shadow-left-pane); }');
    expect(compact).toContain('.side-panel { border-left: var(--zone-hairline); box-shadow: var(--zone-shadow-right-pane); }');
    expect(compact).toContain('.slim-thread-header, .channel-feed-header { border-bottom: var(--zone-hairline); }');
    expect(compact).toContain('.slim-thread-header[data-scrolled="true"], .channel-feed-header[data-scrolled="true"] { box-shadow: var(--zone-shadow-header); }');
    expect(compact).toContain('.composer-form { border-top: var(--zone-hairline); box-shadow: var(--zone-shadow-composer); }');
    expect(compact).toContain('.message { box-shadow: var(--shadow-card); }');
  });

  it('loads zones immediately after the base stylesheet', () => {
    expect(main).toMatch(/import '\.\/styles\.css';\nimport '\.\/styles\/zones\.css';\nimport '\.\/components\/nav\/rowLayout\.css';/);
  });
});
