import { beforeEach, describe, expect, it } from 'vitest';
import { applyAppearance } from '../theme';
import { RAIL_MAX_CHROMA, RAIL_MAX_SATURATION, RAIL_NEUTRAL_POLICY, isNeutralRailColor } from '../lib/railOverrideGuard';

// REQ-02 / AD-007 / ux-contracts §3.1: override --rail-bg с HSL-насыщенностью > 12% отбрасывается.
const root = () => document.documentElement;
const railBg = () => root().style.getPropertyValue('--rail-bg');

describe('theme override guard for --rail-bg (REQ-02)', () => {
  beforeEach(() => {
    root().removeAttribute('style');
  });

  it('drops saturated override --rail-bg=#4a154b (legacy purple)', () => {
    applyAppearance('mattermost-denim', { overrides: { '--rail-bg': '#4a154b' } });
    expect(railBg()).toBe('');
  });

  it('applies neutral override --rail-bg=#f6f7f9', () => {
    applyAppearance('mattermost-denim', { overrides: { '--rail-bg': '#f6f7f9' } });
    expect(railBg()).toBe('#f6f7f9');
  });

  it('drops saturated override in every theme and keeps other overrides intact', () => {
    for (const theme of ['mattermost-denim', 'mattermost-quartz', 'mattermost-onyx', 'sber-corporate', 'telegram-classic'] as const) {
      applyAppearance(theme, { overrides: { '--rail-bg': '#4a154b', '--accent-primary': '#1c58d9' } });
      expect(railBg(), theme).toBe('');
      expect(root().style.getPropertyValue('--accent-primary'), theme).toBe('#1c58d9');
    }
  });

  it('a later neutral snapshot does not resurrect a previously dropped value', () => {
    applyAppearance('mattermost-denim', { overrides: { '--rail-bg': '#4a154b' } });
    applyAppearance('mattermost-denim', { overrides: {} });
    expect(railBg()).toBe('');
  });
});

describe('RAIL_NEUTRAL_POLICY (F-106): граничные фикстуры', () => {
  it('экспортирует пороги и единый объект политики', () => {
    expect(RAIL_MAX_SATURATION).toBe(0.12);
    expect(RAIL_MAX_CHROMA).toBe(0.04);
    expect(RAIL_NEUTRAL_POLICY).toEqual({ maxSaturation: 0.12, maxChroma: 0.04 });
  });

  it('нейтральны: почти белый/чёрный по chroma и низкая HSL-насыщенность', () => {
    expect(isNeutralRailColor('#f6f7f9')).toBe(true); // chroma 0.012, HSL S ≈ 0.20
    expect(isNeutralRailColor('#000a0a')).toBe(true); // chroma ≈ 0.039 ≤ 0.04
    expect(isNeutralRailColor('#ffffff')).toBe(true);
    expect(isNeutralRailColor('rgb(246 247 249)')).toBe(true);
  });

  it('не нейтрален: #1e325c — chroma и HSL-насыщенность выше порогов', () => {
    expect(isNeutralRailColor('#1e325c')).toBe(false);
  });
});
