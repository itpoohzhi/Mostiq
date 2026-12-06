// @vitest-environment jsdom
// Wave 0 / REQ-03 (red): ux-contracts §4.2 (Паспорт: «Суть»/«Ключевые пункты»), T-GUI-03.5.
// Модуль lib/passportText.ts появится в Wave 1-2; импорт динамический (через переменную),
// чтобы красный результат был по утверждению, а не по ошибке резолва.
import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import PassportLinksText from '../components/PassportLinksText';

type Sanitize = (text: string) => string;
interface PassportTextModule { sanitizePassportText?: Sanitize }

const MODULE_PATH = '../lib/passportText';
const ID_PREFIX = 'sgjh89e1k7fa5f7cr6fgc3j7qh';
const PERMALINK = 'https://mm.sberdevices.ru/gj/pl/mezabe9ppgc7dk5qt6xc3qg4w';
const POINT = `${ID_PREFIX}: В ответ на @aaberezin ${PERMALINK} …`;
const RAW_TOKEN = 'xyz9876543210xyz9876543210';

async function loadModule(): Promise<PassportTextModule> {
  try {
    return (await import(/* @vite-ignore */ MODULE_PATH)) as PassportTextModule;
  } catch {
    return {};
  }
}

async function sanitizer(): Promise<Sanitize> {
  const fn = (await loadModule()).sanitizePassportText;
  expect(typeof fn, 'lib/passportText.ts должен экспортировать sanitizePassportText (§4.2)').toBe('function');
  return fn as Sanitize;
}

/** Рендерит очищенный текст тем же компонентом, что и Паспорт. */
function renderPassport(text: string): HTMLElement {
  const { container } = render(createElement('p', null, createElement(PassportLinksText, { text })));
  return container;
}

afterEach(() => cleanup());

describe('sanitizePassportText (REQ-03, §4.2)', () => {
  it('неразрешённый префикс <26-id>: удаляется вместе с двоеточием', async () => {
    const out = (await sanitizer())(POINT);
    expect(out).not.toContain(ID_PREFIX);
    expect(out.trimStart().startsWith(':')).toBe(false);
    expect(out.trimStart().startsWith('В ответ на @aaberezin')).toBe(true);
  });

  it('MM-пермалинк превращается в чип «↗ Сообщение», сырой URL не показывается', async () => {
    const out = (await sanitizer())(POINT);
    expect(out).toContain('↗ Сообщение');
    const container = renderPassport(out);
    const text = container.textContent ?? '';
    expect(text).not.toContain('/pl/mezabe9');
    expect(text).not.toContain('sberdevices.ru');
    expect(text).not.toContain(ID_PREFIX);
    const chip = Array.from(container.querySelectorAll('a')).find((a) => a.textContent === '↗ Сообщение');
    expect(chip, 'в Паспорте должна быть ссылка-чип с текстом «↗ Сообщение»').toBeTruthy();
    expect(chip?.getAttribute('href') ?? '').toContain('/pl/mezabe9');
  });

  it('одиночный 26-символьный токен вне URL удаляется', async () => {
    const out = (await sanitizer())(`Ответил ${RAW_TOKEN} по теме`);
    expect(out).not.toContain(RAW_TOKEN);
    expect(out).toContain('по теме');
  });

  it('внутри обычного URL 26-символьный сегмент не трогается', async () => {
    const url = `https://example.com/a/${RAW_TOKEN}/b`;
    const out = (await sanitizer())(`см. ${url}`);
    expect(out).toContain(url);
  });

  it('обычный текст и @username остаются без изменений; пустая строка даёт пустую', async () => {
    const fn = await sanitizer();
    expect(fn('Проверить алерт @aaberezin до пятницы')).toBe('Проверить алерт @aaberezin до пятницы');
    expect(fn('')).toBe('');
  });

  it('готовая Markdown-ссылка не оборачивается повторно: одна ссылка, исходные label и href', async () => {
    const fn = await sanitizer();
    const href = 'https://chat.example/team/pl/abcdefghijklmnopqrstuvwxyz';
    const out = fn(`[Источник](${href})`);
    expect(out).toBe(`[Источник](${href})`);
    expect(out.match(/\]\(/g)?.length).toBe(1);
    expect(out.match(/\[/g)?.length).toBe(1);
    expect(fn(`См. [Источник](${href}), далее.`)).toBe(`См. [Источник](${href}), далее.`);
  });

  it('идемпотентность: sanitize(sanitize(x)) === sanitize(x)', async () => {
    const fn = await sanitizer();
    const href = 'https://chat.example/team/pl/abcdefghijklmnopqrstuvwxyz';
    const inputs = [
      href,
      `см. ${href}.`,
      `(${href})`,
      'https://example.com/a/b?c=d',
      `[Источник](${href})`,
      `[↗ Сообщение](${href})`,
      '[Docs](https://example.com/docs)',
      `${ID_PREFIX}: ${PERMALINK} и [Docs](https://example.com/docs) и https://example.com/x.`,
      POINT,
    ];
    for (const input of inputs) {
      const once = fn(input);
      expect(fn(once), `не идемпотентно для: ${input}`).toBe(once);
    }
  });

  it('голый MM-пермалинк по-прежнему превращается в [↗ Сообщение](url)', async () => {
    const fn = await sanitizer();
    const href = 'https://chat.example/team/pl/abcdefghijklmnopqrstuvwxyz';
    expect(fn(href)).toBe(`[↗ Сообщение](${href})`);
    expect(fn(`см. ${href}.`)).toBe(`см. [↗ Сообщение](${href}).`);
    expect(fn('https://example.com/a/b')).toBe('https://example.com/a/b');
  });
});
