import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_DIR = resolve(import.meta.dirname, '..');

function parseNumVar(block: string, name: string): number {
  const m = block.match(new RegExp(`${name}:\\s*(\\d+)px`));
  return m ? Number(m[1]) : NaN;
}

describe('density presets & dark divider tokens (REQ-08/REQ-12)', () => {
  it('enforces high-contrast compact/cozy/roomy density presets and 85% divider', () => {
    const tokens = readFileSync(resolve(SRC_DIR, 'tokens.css'), 'utf8');
    const compact = tokens.match(/:root\[data-density="compact"\]\s*\{([^}]+)\}/)?.[1] ?? '';
    const cozy = tokens.match(/:root\[data-density="cozy"\]\s*\{([^}]+)\}/)?.[1] ?? '';
    const roomy = tokens.match(/:root\[data-density="roomy"\]\s*\{([^}]+)\}/)?.[1] ?? '';

    expect(parseNumVar(compact, '--feed-gap')).toBe(10);
    expect(parseNumVar(compact, '--group-gap')).toBe(2);
    expect(parseNumVar(cozy, '--feed-gap')).toBe(18);
    expect(parseNumVar(cozy, '--group-gap')).toBe(4);
    expect(parseNumVar(roomy, '--feed-gap')).toBe(30);
    expect(parseNumVar(roomy, '--group-gap')).toBe(8);

    expect(parseNumVar(compact, '--feed-gap') / parseNumVar(compact, '--group-gap')).toBeGreaterThanOrEqual(3);
    expect(parseNumVar(roomy, '--feed-gap') / parseNumVar(compact, '--feed-gap')).toBeGreaterThanOrEqual(2.5);
    expect(tokens).toMatch(/--message-divider:\s*color-mix\(in srgb, var\(--border-default, currentColor\) 85%, transparent\)/);
  });
});
