// UX-v11 REQ-02: пастельные дудл-обои Telegram (двухслойные), режимы wallpaper_mode и CSP img-src data:.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import uiPresets from '../../../../packages/mostiq-core/src/ui-presets.json';
import { applyAppearance } from '../theme';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = resolve(SRC, '..');
const THEME_DIR = join(SRC, 'styles', 'themes');
const THEMES = ['denim', 'quartz', 'sber', 'telegram', 'onyx'];
const read = (path: string) => readFileSync(path, 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function tokenValue(css: string, token: string): string {
  const m = stripComments(css).match(new RegExp(`(?:^|[\\s;{])${token}\\s*:\\s*([^;]+);`));
  return m ? m[1].trim() : '';
}

/** Декодирует data-URI SVG из значения токена. */
function decodeSvg(value: string): string {
  const m = value.match(/^url\("data:image\/svg\+xml,([^"]+)"\)$/);
  expect(m, 'значение должно быть url("data:image/svg+xml,...")').not.toBeNull();
  return decodeURIComponent(m![1]);
}

const SHAPE_RE = /<(path|circle|rect|ellipse|line|polyline|polygon)\b/g;

describe('REQ-02: CSP разрешает data: для изображений, но не внешние источники', () => {
  const html = read(join(DESKTOP, 'index.html'));
  const csp = html.match(/Content-Security-Policy"\s+content="([^"]+)"/)?.[1] ?? '';
  const imgSrc = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('img-src')) ?? '';

  it('img-src содержит self, blob: и data:', () => {
    expect(imgSrc.split(/\s+/)).toEqual(expect.arrayContaining(["'self'", 'blob:', 'data:']));
  });
  it('img-src без http:/https:/подстановок', () => {
    expect(imgSrc).not.toMatch(/https?:|\*/);
  });
});

describe('REQ-02: дудл-тайл 420x420', () => {
  it.each(THEMES)('%s: бесшовная мозаика, >= 20 фигур, 0 внешних URL', (theme) => {
    const css = read(join(THEME_DIR, `${theme}.css`));
    expect(tokenValue(css, '--feed-wallpaper-size')).toBe('420px 420px');
    const svg = decodeSvg(tokenValue(css, '--feed-wallpaper-image'));
    expect(svg).toContain("width='420'");
    expect(svg).toContain("height='420'");
    expect(svg).toContain("stroke-width='1.5'");
    expect((svg.match(SHAPE_RE) ?? []).length).toBeGreaterThanOrEqual(20);
    expect((svg.match(/<g transform=/g) ?? []).length).toBeGreaterThanOrEqual(28);
    expect(svg.replace("xmlns='http://www.w3.org/2000/svg'", '')).not.toMatch(/https?:|url\(/i);
  });

  it.each(THEMES.filter((t) => t !== 'onyx'))('%s: светлый штрих с opacity 0.18', (theme) => {
    const svg = decodeSvg(tokenValue(read(join(THEME_DIR, `${theme}.css`)), '--feed-wallpaper-image'));
    expect(svg).toContain("stroke-opacity='0.18'");
  });

  it('onyx: штрих #c9ced6 с opacity 0.09', () => {
    const svg = decodeSvg(tokenValue(read(join(THEME_DIR, 'onyx.css')), '--feed-wallpaper-image'));
    expect(svg).toContain("stroke='#c9ced6'");
    expect(svg).toContain("stroke-opacity='0.09'");
  });

  it('tokens.css содержит дефолтные токены обоев', () => {
    const css = read(join(SRC, 'tokens.css'));
    expect(tokenValue(css, '--feed-wallpaper-size')).toBe('420px 420px');
    expect(tokenValue(css, '--feed-wallpaper-gradient')).toMatch(/^radial-gradient\(/);
    expect((decodeSvg(tokenValue(css, '--feed-wallpaper-image')).match(SHAPE_RE) ?? []).length).toBeGreaterThanOrEqual(20);
  });
});

describe('REQ-02: bootstrap в index.html валидирует wallpaper по allowlist', () => {
  const html = read(join(DESKTOP, 'index.html'));
  it('allowlist 7 режимов и откат на gray; wallpaper не идёт через общий цикл присваивания', () => {
    expect(html).toContain("const wallpaperModes = ['gray', 'theme', 'sage', 'sand', 'lavender', 'sky', 'off'];");
    expect(html).toContain("data.wallpaper = wallpaperModes.includes(wallpaper) ? wallpaper : 'gray';");
    expect(html).not.toMatch(/wallpaper:\s*appearance\./);
  });
  it.each([
    ['theme', 'theme'], ['sage', 'sage'], ['sand', 'sand'], ['lavender', 'lavender'],
    ['sky', 'sky'], ['off', 'off'], ['gray', 'gray'], ['"><x', 'gray'], ['bogus', 'gray'], [undefined, 'gray'],
  ])(
    'значение %s -> data-wallpaper=%s', (input, expected) => {
      const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
      const dataset: Record<string, string> = {};
      const store = { mostiq_appearance: JSON.stringify({ wallpaper_mode: input }) } as Record<string, string>;
      const doc = { documentElement: { dataset } };
      const ls = { getItem: (k: string) => store[k] ?? null };
      new Function('document', 'localStorage', script)(doc, ls);
      expect(dataset.wallpaper).toBe(expected);
    },
  );
});

describe('REQ-02: два режима градиента (gray / theme) в каждой теме', () => {
  const stops = (v: string) => (v.match(/radial-gradient\(at /g) ?? []).length;

  it.each(THEMES)('%s: базовый серый градиент из 4 точек + override для data-wallpaper="theme"', (theme) => {
    const css = read(join(THEME_DIR, `${theme}.css`));
    expect(stops(tokenValue(css, '--feed-wallpaper-gradient'))).toBe(4);
    const override = stripComments(css).match(/\[data-wallpaper="theme"\][^{]*\{([^}]+)\}/);
    expect(override, `${theme}: нет блока [data-wallpaper="theme"]`).not.toBeNull();
    expect(stops(override![1])).toBe(4);
    expect(override![1]).not.toBe(tokenValue(css, '--feed-wallpaper-gradient'));
  });

  it('telegram: классический шалфейно-песочный спектр владельца', () => {
    const css = read(join(THEME_DIR, 'telegram.css'));
    for (const color of ['#dde3c6', '#b6d0be', '#e3e5c0', '#c3d9c5']) expect(css).toContain(color);
  });

  it('--feed-wallpaper-bg остаётся одиночным цветом (контраст T-GUI-02.3)', () => {
    for (const theme of THEMES) {
      const value = tokenValue(read(join(THEME_DIR, `${theme}.css`)), '--feed-wallpaper-bg');
      expect(value).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('REQ-02: bubbles.css применяет двухслойный фон к ленте и общей ленте', () => {
  const css = stripComments(read(join(SRC, 'styles', 'bubbles.css')));
  it('feed-scroll и global-feed-scroll используют оба слоя', () => {
    expect(css).toContain('.global-feed-scroll');
    expect(css).toContain('background-image: var(--feed-wallpaper-image), var(--feed-wallpaper-gradient);');
    expect(css).toContain('background-attachment: scroll;');
  });
  it('background-repeat/size перечисляют все 5 слоёв (1 SVG + 4 radial-gradient)', () => {
    const block = css.match(/\.feed-scroll,[^{]*\.global-feed-scroll\s*\{([^}]+)\}/)![1];
    const list = (prop: string) => block.match(new RegExp(`${prop}:\\s*([^;]+);`))![1].trim()
      .split(/,(?![^(]*\))/).map((s) => s.trim());
    const gradient = tokenValue(read(join(THEME_DIR, 'denim.css')), '--feed-wallpaper-gradient');
    const layers = 1 + (gradient.match(/radial-gradient\(/g) ?? []).length;
    expect(layers).toBe(5);
    expect(list('background-repeat')).toEqual(['repeat', 'no-repeat', 'no-repeat', 'no-repeat', 'no-repeat']);
    expect(list('background-size')).toEqual(['var(--feed-wallpaper-size)', '100% 100%', '100% 100%', '100% 100%', '100% 100%']);
    expect(list('background-repeat')).toHaveLength(layers);
    expect(list('background-size')).toHaveLength(layers);
  });
  it('data-wallpaper="off" отключает рисунок', () => {
    expect(css).toMatch(/\[data-wallpaper="off"\][^{]*\.feed-scroll[\s\S]*?background-image:\s*none;/);
  });
});

describe('REQ-02: wallpaper_mode в пресетах и теме', () => {
  afterEach(() => { delete document.documentElement.dataset.wallpaper; });

  it('все 5 пресетов: wallpaper_mode = gray, список из 7 режимов', () => {
    expect(uiPresets.presets).toHaveLength(5);
    for (const preset of uiPresets.presets) expect(preset.bundle.wallpaper_mode).toBe('gray');
    expect(uiPresets.wallpaperModes).toEqual(['gray', 'theme', 'sage', 'sand', 'lavender', 'sky', 'off']);
  });

  it('applyAppearance выставляет data-wallpaper для всех 7 режимов и откатывается на gray', () => {
    applyAppearance('mattermost-denim');
    expect(document.documentElement.dataset.wallpaper).toBe('gray');
    for (const mode of ['theme', 'sage', 'sand', 'lavender', 'sky', 'off'] as const) {
      applyAppearance('telegram-classic', { wallpaper_mode: mode });
      expect(document.documentElement.dataset.wallpaper).toBe(mode);
    }
    applyAppearance('telegram-classic', { wallpaper_mode: 'bogus' });
    expect(document.documentElement.dataset.wallpaper).toBe('gray');
  });
});

describe('UX-v13 REQ-07: wallpaper-palettes.css (sage, sand, lavender, sky + mattermost-onyx)', () => {
  const css = stripComments(read(join(SRC, 'styles', 'wallpaper-palettes.css')));
  const palettes = ['sage', 'sand', 'lavender', 'sky'] as const;
  const stops = (v: string) => (v.match(/radial-gradient\(at /g) ?? []).length;

  it('без [data-color-scheme] и внешних http(s) URL', () => {
    expect(css).not.toContain('[data-color-scheme');
    expect(css).not.toMatch(/https?:\/\//i);
  });

  it.each(palettes)('палитра %s: светлый и тёмный onyx блоки с одиночным #hex bg и ровно 4 radial-gradient', (name) => {
    const light = css.match(new RegExp(`:root\\[data-wallpaper="${name}"\\]\\s*\\{([^}]+)\\}`));
    const dark = css.match(new RegExp(`:root\\[data-theme="mattermost-onyx"\\]\\[data-wallpaper="${name}"\\]\\s*\\{([^}]+)\\}`));
    expect(light, `нет светлого блока ${name}`).not.toBeNull();
    expect(dark, `нет тёмного onyx блока ${name}`).not.toBeNull();
    for (const block of [light![1], dark![1]]) {
      expect(tokenValue(block, '--feed-wallpaper-bg')).toMatch(/^#[0-9a-f]{6}$/i);
      expect(stops(tokenValue(block, '--feed-wallpaper-gradient'))).toBe(4);
    }
  });
});
