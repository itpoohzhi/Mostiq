// Wave 0 (red): статические гейты стиля UX-v10, T-GUI-00.1, 00.2, 00.4, 00.5, 00.6 и 02.5 (статическая часть).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const THIS_FILE = fileURLToPath(import.meta.url);
const SRC = resolve(dirname(THIS_FILE), '..');
const DESKTOP = resolve(SRC, '..');
const THEME_DIR = join(SRC, 'styles', 'themes');
const THEMES = ['denim', 'quartz', 'onyx', 'sber', 'telegram'];

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function walk(dir: string, exts: string[], out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function defines(css: string, token: string): boolean {
  return new RegExp(`(?:^|[\\s;{])${token}\\s*:`).test(stripComments(css));
}

function tokenValue(css: string, token: string): string | null {
  const m = stripComments(css).match(new RegExp(`(?:^|[\\s;{])${token}\\s*:\\s*([^;]+);`));
  return m ? m[1].trim() : null;
}

// T-GUI-00.1: литералы цвета (URL-кодированный %23 в data-URI не ловится).
const COLOR_LITERAL = /#[0-9a-f]{3,8}\b|rgba?\(/i;
const NO_LITERAL_FILES = [
  'electron/toast-html.mjs',
  'src/components/feed/MessageAttachments.tsx',
  'src/components/feed/BotHeader.tsx',
  'src/components/nav/ThreadFilterTabs.tsx',
  'src/components/nav/CrtToolbar.tsx',
  'src/styles/attachments.css',
  'src/styles/bot.css',
];

// T-GUI-00.5: обязательные токены каждой темы.
const RAIL_TOKENS = [
  '--rail-bg', '--rail-bg-top', '--rail-bg-mid', '--rail-bg-bottom', '--rail-border', '--rail-divider',
  '--rail-text', '--rail-text-secondary', '--rail-text-muted', '--rail-hover', '--rail-active',
  '--rail-item-active-bg', '--rail-active-fg', '--rail-active-bar', '--rail-focus-ring',
  '--rail-edge-highlight', '--rail-badge-bg', '--rail-badge-fg', '--rail-search-bg', '--rail-search-border',
  '--rail-search-placeholder', '--rail-segment-bg', '--rail-segment-active-bg', '--rail-segment-shadow',
  '--crt-toolbar-bg', '--crt-toolbar-border', '--rail-status-wait', '--rail-status-done', '--rail-status-danger',
];
const WALLPAPER_TOKENS = ['--feed-wallpaper-bg', '--feed-wallpaper-image', '--feed-wallpaper-size', '--feed-wallpaper-gradient'];
const ATT_TOKENS = ['--att-bg', '--att-border', '--att-default', '--att-good', '--att-warning', '--att-danger'];
const BOT_TOKENS = ['--badge-bot-bg', '--badge-bot-fg', '--bot-avatar-bg', '--bot-avatar-fg'];
const MISC_TOKENS = ['--surface-skeleton', '--shadow-popover'];
const ALL_TOKENS = [...RAIL_TOKENS, ...WALLPAPER_TOKENS, ...ATT_TOKENS, ...BOT_TOKENS, ...MISC_TOKENS];

describe('T-GUI-00.1: нет литералов цвета в перечисленных файлах', () => {
  it.each(NO_LITERAL_FILES)('%s существует и без #hex/rgb()/rgba()', (rel) => {
    const abs = join(DESKTOP, rel);
    expect(existsSync(abs), `файл ${rel} должен существовать`).toBe(true);
    const hits = read(abs).split('\n')
      .map((line, i) => ({ line, n: i + 1 }))
      .filter(({ line }) => COLOR_LITERAL.test(line))
      .map(({ line, n }) => `${rel}:${n}: ${line.trim()}`);
    expect(hits).toEqual([]);
  });
});

describe('T-GUI-00.2: main.tsx подключает attachments.css и bot.css', () => {
  const main = read(join(SRC, 'main.tsx'));
  it('импортирует ./styles/attachments.css', () => {
    expect(main).toMatch(/import\s+['"]\.\/styles\/attachments\.css['"]/);
  });
  it('импортирует ./styles/bot.css', () => {
    expect(main).toMatch(/import\s+['"]\.\/styles\/bot\.css['"]/);
  });
  it('порядок: после bubbles.css и до styles.css', () => {
    const idx = (s: string) => main.search(new RegExp(`import\\s+['"]${s.replace(/[./]/g, '\\$&')}['"]`));
    const bubbles = idx('./styles/bubbles.css');
    const att = idx('./styles/attachments.css');
    const bot = idx('./styles/bot.css');
    const styles = idx('./styles.css');
    expect(att).toBeGreaterThan(bubbles);
    expect(bot).toBeGreaterThan(bubbles);
    expect(styles).toBeGreaterThan(att);
    expect(styles).toBeGreaterThan(bot);
  });
});

describe('T-GUI-00.4: нет устаревшего --bot-badge-*', () => {
  it('в src/** (кроме этого теста) 0 совпадений', () => {
    const needle = ['--bot', 'badge-'].join('-');
    const hits = walk(SRC, ['.css', '.ts', '.tsx'])
      .filter((f) => f !== THIS_FILE)
      .filter((f) => read(f).includes(needle))
      .map((f) => relative(DESKTOP, f));
    expect(hits).toEqual([]);
  });
});

describe('T-GUI-00.5: каждая тема определяет все токены §3.3/§3.4/§5.4/§6.2', () => {
  it.each(THEMES)('%s.css', (theme) => {
    const css = read(join(THEME_DIR, `${theme}.css`));
    const missing = ALL_TOKENS.filter((t) => !defines(css, t));
    expect(missing).toEqual([]);
  });
});

describe('T-GUI-00.6: нет селектора по data-color-scheme', () => {
  it('в src/**/*.css 0 совпадений', () => {
    const hits = walk(SRC, ['.css'])
      .filter((f) => stripComments(read(f)).includes('[data-color-scheme'))
      .map((f) => relative(DESKTOP, f));
    expect(hits).toEqual([]);
  });
});

describe('T-GUI-02.5 (статика): обои — data-URI без внешних http(s)', () => {
  const stripNs = (s: string) => s.replace(/xmlns='http:\/\/www\.w3\.org\/2000\/svg'/g, '');

  it.each(THEMES)('%s: --feed-wallpaper-image = data:image/svg+xml без http после удаления xmlns', (theme) => {
    const value = tokenValue(read(join(THEME_DIR, `${theme}.css`)), '--feed-wallpaper-image');
    expect(value, `${theme}: --feed-wallpaper-image не определён`).not.toBeNull();
    expect(value!.startsWith('url("data:image/svg+xml')).toBe(true);
    expect(stripNs(value!)).not.toMatch(/https?:/i);
  });

  it('onyx: штрих обоев отличается от светлых (c9ced6)', () => {
    const onyx = tokenValue(read(join(THEME_DIR, 'onyx.css')), '--feed-wallpaper-image');
    const denim = tokenValue(read(join(THEME_DIR, 'denim.css')), '--feed-wallpaper-image');
    expect(onyx, 'onyx: --feed-wallpaper-image не определён').not.toBeNull();
    expect(onyx).toContain('c9ced6');
    expect(denim ?? '').not.toContain('c9ced6');
  });

  it.each(THEMES)('%s: --feed-wallpaper-size = 420px 420px и есть слой --feed-wallpaper-gradient', (theme) => {
    const css = read(join(THEME_DIR, `${theme}.css`));
    expect(tokenValue(css, '--feed-wallpaper-size')).toBe('420px 420px');
    expect(tokenValue(css, '--feed-wallpaper-gradient')).toMatch(/^radial-gradient\(/);
  });

  it('bubbles.css: подложка через токены, внешних http(s) нет', () => {
    const css = stripComments(read(join(SRC, 'styles', 'bubbles.css')));
    expect(css).toContain('var(--feed-wallpaper-bg)');
    expect(css).toContain('var(--feed-wallpaper-image)');
    expect(css).toContain('var(--feed-wallpaper-gradient)');
    expect(css).toContain('var(--feed-wallpaper-size)');
    expect(stripNs(css)).not.toMatch(/https?:\/\//i);
  });
});
