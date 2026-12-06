import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderToastHtml } from '../../electron/toast-html.mjs';
import { renderToastInlineMarkdown, safeToastHref } from '../../electron/toast-markdown.mjs';

// REQ-01 (AD-006): Markdown в тосте — ссылки, безопасные схемы, обрезка, картинки.
// Контракт через публичный вход toast-html.mjs (реэкспорт из будущего toast-markdown.mjs).

const now = new Date(2026, 11, 3, 15, 30, 0).getTime();
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const render = (body: string, extra: Record<string, unknown> = {}) =>
  renderToastHtml({ author_name: 'Proxy alerts', body, ...extra }, '', { now });
const textOf = (html: string) => parse(html).querySelector('.text')?.textContent ?? '';

describe('toast markdown v10: ссылки', () => {
  it('одинарное экранирование & в href (нет &amp;amp;)', () => {
    const html = render('[x](https://e.test/?a=1&b=2)');
    expect(html).toContain('href="https://e.test/?a=1&amp;b=2"');
    expect(html).not.toContain('&amp;amp;');
  });

  it('ссылка с пробелом в URL остаётся одной ссылкой с label', () => {
    const doc = parse(render('[L](https://e.test/a b)'));
    const links = doc.querySelectorAll('.text a');
    expect(links.length).toBe(1);
    expect(links[0].textContent).toBe('L');
    expect(doc.querySelector('.text')?.textContent).toBe('L');
  });

  it('[no value] в URL: ровно один <a> с текстом «🔕 M»', () => {
    const doc = parse(render('[🔕 M](https://g.test/s?m=r%3D[no value]&n=1)'));
    const links = doc.querySelectorAll('.text a');
    expect(links.length).toBe(1);
    expect(links[0].textContent).toBe('🔕 M');
    expect(doc.querySelector('.text')?.textContent).toBe('🔕 M');
  });

  it.each([
    ['javascript', '[bad](javascript:alert(1))'],
    ['data', '[bad](data:text/html;base64,PHNjcmlwdD4=)'],
    ['vbscript', '[bad](vbscript:msgbox(1))'],
  ])('%s: схема отбрасывается — только label без висящей ")"', (scheme, md) => {
    const html = render(md);
    const doc = parse(html);
    expect(doc.querySelectorAll('.text a').length).toBe(0);
    expect(doc.querySelector('.text')?.textContent).toBe('bad');
    expect(html).not.toContain(`${scheme}:`);
  });
});

describe('toast markdown v10: IPv6 authority и safeToastHref', () => {
  it('safeToastHref сохраняет IPv6-хост', () => {
    expect(safeToastHref('http://[::1]:8787/')).toBe('http://[::1]:8787/');
    expect(safeToastHref('https://[2001:db8::1]/a[b]')).toBe('https://[2001:db8::1]/a%5Bb%5D');
  });

  it('safeToastHref: IPv6 + [no value] в query', () => {
    expect(safeToastHref('https://[2001:db8::1]:8443/alerts?reason=[no value]')).toBe(
      'https://[2001:db8::1]:8443/alerts?reason=%5Bno%20value%5D',
    );
    expect(safeToastHref('http://[::1]:8787/path?x=[no value]')).toBe('http://[::1]:8787/path?x=%5Bno%20value%5D');
  });

  it('safeToastHref: Grafana URL с [no value] по-прежнему кодируется', () => {
    expect(safeToastHref('https://g.test/s?m=r%3D[no value]&n=1')).toContain('%5Bno%20value%5D');
  });

  it.each(['javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'file:///etc/passwd', 'vbscript:msgbox(1)', '', '   '])(
    'safeToastHref отклоняет %j',
    (u) => {
      expect(safeToastHref(u)).toBeNull();
    },
  );

  it('safeToastHref принимает mailto:', () => {
    expect(safeToastHref('mailto:a@b.test')).toBe('mailto:a@b.test');
  });

  it('renderToastInlineMarkdown: [локально](http://[::1]:8787/) → <a> с IPv6', () => {
    const html = renderToastInlineMarkdown('[локально](http://[::1]:8787/)');
    expect(html).toContain('<a href="http://[::1]:8787/" target="_blank" rel="noopener noreferrer">локально</a>');
  });

  it('renderToastInlineMarkdown: IPv6 с [no value] и & в query, без двойного экранирования', () => {
    const html = renderToastInlineMarkdown('[a](https://[2001:db8::1]:8443/alerts?reason=[no value]&n=1)');
    expect(html).toContain('href="https://[2001:db8::1]:8443/alerts?reason=%5Bno%20value%5D&amp;n=1"');
    expect(html).not.toContain('&amp;amp;');
  });

  it('renderToastInlineMarkdown: javascript:/data: не дают <a>', () => {
    expect(renderToastInlineMarkdown('[x](javascript:alert(1))')).not.toContain('<a');
    expect(renderToastInlineMarkdown('[x](data:text/html;base64,PHNjcmlwdD4=)')).not.toContain('<a');
  });
});

describe('toast markdown v10: обрезка и картинки', () => {
  it('тело 500 символов, обрезанное на «**незакры…», не даёт ** в textContent', () => {
    const body = `${'a'.repeat(395)}**незакрытое жирное и ещё текст до пятисот символов${'z'.repeat(60)}`;
    expect(Array.from(body).length).toBeGreaterThan(400);
    const html = render(body);
    expect(textOf(html)).not.toContain('**');
    expect(textOf(html).startsWith('a'.repeat(395))).toBe(true);
  });

  it('![x](url) даёт «🖼 x» и 0 <img>', () => {
    const html = render('![x](https://e.com/a.png)');
    expect(html).not.toMatch(/<img/i);
    expect(parse(html).querySelectorAll('img').length).toBe(0);
    expect(textOf(html)).toContain('🖼 x');
    expect(textOf(html)).not.toContain('![');
  });
});

describe('toast markdown v10: токены темы (T-GUI-01.2)', () => {
  it('TOAST_THEME_CSS в toast.mjs содержит 5 новых токенов', () => {
    // npm --prefix apps/desktop run test запускает vitest с cwd = apps/desktop
    const src = readFileSync(resolve(process.cwd(), 'electron/toast.mjs'), 'utf8');
    for (const token of ['--toast-code-bg:', '--toast-link:', '--toast-strong-fg:', '--toast-accent-alert:', '--toast-mono:']) {
      expect(src).toContain(token);
    }
  });
});

describe('toast markdown v10: восстановление слотов (F-111)', () => {
  it('код в label ссылки внутри bold и >5 слотов подряд — без остаточных \u0000', () => {
    const links = Array.from({ length: 8 }, (_v, i) => `[l${i}](https://e.test/${i})`).join(' ');
    const out = renderToastInlineMarkdown(`**[a \`code\` b](https://e.test/x)** ${links} \`c1\` \`c2\``);
    expect(out.includes('\u0000')).toBe(false);
    expect(out).toContain('<strong>');
    expect(out).toContain('<code>code</code>');
    expect(out).toContain('<code>c2</code>');
    expect((out.match(/<a /g) ?? []).length).toBe(9);
    expect(out).toContain('>l7</a>');
  });
});
