// Wave 0 / REQ-06 (red): ux-contracts §7.3. Модуль lib/alertText.ts появится в Wave 1-2.
// Импорт динамический (через переменную), чтобы красный результат был по утверждению, а не по ошибке резолва.
import { describe, expect, it } from 'vitest';

interface AlertTextModule {
  isAlertLikeText?: (text: string) => boolean;
  splitLeadingTag?: (text: string) => unknown;
}

const MODULE_PATH = '../lib/alertText';

async function loadAlertText(): Promise<AlertTextModule> {
  try {
    return (await import(/* @vite-ignore */ MODULE_PATH)) as AlertTextModule;
  } catch {
    return {};
  }
}

async function isAlertLike(): Promise<(text: string) => boolean> {
  const fn = (await loadAlertText()).isAlertLikeText;
  expect(typeof fn, 'lib/alertText.ts должен экспортировать isAlertLikeText (§7.3)').toBe('function');
  return fn as (text: string) => boolean;
}

const DEAD_URLS = '[dead_urls] 1/305: 6748; 1/127: 1; 1/129: 1';

describe('isAlertLikeText: ведущий тег ^\\[[a-z0-9_]+\\] (§7.3)', () => {
  it('распознаёт числовой алерт с тегом [dead_urls]', async () => {
    expect((await isAlertLike())(DEAD_URLS)).toBe(true);
  });

  it('обычный текст — не алерт', async () => {
    expect((await isAlertLike())('привет')).toBe(false);
  });

  it('пустая строка и пустой тег — не алерт', async () => {
    const fn = await isAlertLike();
    expect(fn('')).toBe(false);
    expect(fn('[] 1/2: 3')).toBe(false);
  });

  it('тег не в начале строки — не алерт', async () => {
    expect((await isAlertLike())('привет [dead_urls] 1/305: 6748')).toBe(false);
  });
});

describe('splitLeadingTag: отделяет тег от остального тела (§7.3)', () => {
  it('возвращает тег dead_urls и хвост без потери данных', async () => {
    const fn = (await loadAlertText()).splitLeadingTag;
    expect(typeof fn, 'lib/alertText.ts должен экспортировать splitLeadingTag (§7.3)').toBe('function');
    const dump = JSON.stringify(fn!(DEAD_URLS));
    expect(dump).toContain('dead_urls');
    expect(dump).toContain('1/305: 6748; 1/127: 1; 1/129: 1');
  });
});

describe('F-022: Markdown-ссылка не считается ведущим тегом', () => {
  const LINK = '[docs](https://x.com) подробности';

  it('[docs](url) остаётся нетронутой и не алерт', async () => {
    const mod = await loadAlertText();
    const isAlert = mod.isAlertLikeText as (text: string, isBot?: boolean) => boolean;
    expect(mod.splitLeadingTag!(LINK)).toEqual({ tag: null, rest: LINK });
    expect(isAlert(LINK, false)).toBe(false);
  });

  it('[dead_urls] foo — тег и хвост', async () => {
    const mod = await loadAlertText();
    const isAlert = mod.isAlertLikeText as (text: string, isBot?: boolean) => boolean;
    expect(mod.splitLeadingTag!('[dead_urls] foo')).toEqual({ tag: 'dead_urls', rest: 'foo' });
    expect(isAlert('[dead_urls] foo', false)).toBe(true);
  });

  it('[dead_urls] без хвоста — пустой rest', async () => {
    expect((await loadAlertText()).splitLeadingTag!('[dead_urls]')).toEqual({ tag: 'dead_urls', rest: '' });
  });

  it('тег, слипшийся с текстом ([x]foo), не считается тегом', async () => {
    expect((await loadAlertText()).splitLeadingTag!('[x]foo')).toEqual({ tag: null, rest: '[x]foo' });
  });
});
