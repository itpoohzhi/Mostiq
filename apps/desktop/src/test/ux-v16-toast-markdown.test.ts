// @ts-nocheck — .mjs-модули без типов
import { describe, expect, it } from 'vitest';
import { replaceToastEmojis, wrapToastEmojiGlyphs } from '../../electron/toast-emoji.mjs';
import { normalizeToastPayload, renderToastHtml } from '../../electron/toast-html.mjs';
import { renderToastInlineMarkdown, sliceToastText, stripToastMarkdown } from '../../electron/toast-markdown.mjs';

const pill = (html: string) => html.match(/<div class="toast-thread-row" data-testid="toast-thread-row">([\s\S]*?)<\/div>/)?.[1] ?? '';
const text = (html: string) => html.match(/<div class="text">([\s\S]*?)<\/div>/)?.[1] ?? '';
const title = (html: string) => html.match(/<div class="title" data-testid="toast-title">([\s\S]*?)<\/div>/)?.[1] ?? '';

describe('ux-v16 toast markdown + emoji', () => {
  it('рендерит полный inline-Markdown с :emoji:', () => {
    const html = renderToastInlineMarkdown('@shdevopsteam :large_orange_circle: **Alert** ~~old~~ `code` [link](https://example.com)');
    expect(html).toContain('🟠');
    expect(html).toContain('<strong>Alert</strong>');
    expect(html).toContain('<del>old</del>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('<a href="https://example.com/" target="_blank" rel="noopener noreferrer">link</a>');
    expect(html).toContain('<span class="toast-mention">@shdevopsteam</span>');
    expect(html).not.toContain(':large_orange_circle:');
  });

  it('смежные шорткоды и таймстемпы', () => {
    expect(replaceToastEmojis(':rocket::large_orange_circle:')).toBe('🚀🟠');
    expect(renderToastInlineMarkdown(':rocket::large_orange_circle:')).toBe('<span class="toast-emoji">🚀</span><span class="toast-emoji">🟠</span>');
    expect(replaceToastEmojis('в 12:00:00 :146: :unknown:')).toBe('в 12:00:00 146% :unknown:');
    expect(renderToastInlineMarkdown('at 12:00:00')).toBe('at 12:00:00');
  });

  it('sliceToastText/strip не режут шорткод до замены', () => {
    const src = `${'a'.repeat(8)} :large_orange_circle: tail`;
    const cut = sliceToastText(src, 10);
    expect(cut).toBe(`${'a'.repeat(8)} 🟠`);
    expect(cut).not.toContain(':large_o');
    expect(stripToastMarkdown('**x** :fire:')).toBe('x 🔥');
  });

  it('thread_title / author_name / body: эмодзи без обрезки шорткода', () => {
    const raw = {
      thread_title: `${'t'.repeat(190)} ${':large_orange_circle: '.repeat(3)}`,
      author_name: `${'u'.repeat(110)} :large_orange_circle:`,
      channel_name: 'ops',
      body: `${'b'.repeat(395)} :large_orange_circle:`,
    };
    const p = normalizeToastPayload(raw);
    for (const v of [p.thread_title, p.author_name, p.title, p.body]) {
      expect(v).not.toMatch(/:large_o?r?a?n?g?e?_?c?i?r?c?l?e?$/);
      expect(v).not.toContain(':large_');
    }
    expect(p.thread_title).toContain('🟠');
    const html = renderToastHtml(raw);
    expect(pill(html)).toContain('🟠');
    expect(pill(html)).not.toContain(':large_');
    expect(text(html)).not.toContain(':large_');
    expect(title(html)).not.toContain(':large_');
  });

  it('Markdown работает в title, heading и body; XSS экранируется', () => {
    const html = renderToastHtml({
      thread_title: '**Тред** :rocket:', author_name: '_Автор_ :fire:', channel_name: 'ops',
      body: '@bob :warning: **ok** <script>alert(1)</script>',
    });
    expect(pill(html)).toContain('<strong>Тред</strong> <span class="toast-emoji">🚀</span>');
    expect(title(html)).toContain('<em>Автор</em> <span class="toast-emoji">🔥</span>');
    expect(text(html)).toContain('<span class="toast-mention">@bob</span> <span class="toast-emoji">⚠️</span> <strong>ok</strong>');
    expect(html).not.toContain('<script>');
  });

  it('графемные кластеры эмодзи не разрываются, 146% не оборачивается', () => {
    for (const g of ['👍🏽', '🤷‍♂️', '🤦‍♀️', '🧑‍💻', '❤️‍🔥']) {
      const w = `<span class="toast-emoji">${g}</span>`;
      // кластер либо целиком в span, либо нетронут — но никогда не разорван
      expect([g, w]).toContain(wrapToastEmojiGlyphs(g));
      expect([g, w]).toContain(renderToastInlineMarkdown(g));
    }
    expect(renderToastInlineMarkdown('CPU 146%')).toBe('CPU 146%');
    expect(renderToastInlineMarkdown('скидка 146%')).toBe('скидка 146%');
    expect(wrapToastEmojiGlyphs('146%')).not.toContain('toast-emoji');
  });

  it('код, URL и dest ссылок защищены от подстановки эмодзи', () => {
    expect(renderToastInlineMarkdown('[a](https://host/p/:fire:)')).toContain('href="https://host/p/:fire:"');
    const fenced = renderToastInlineMarkdown('```\n:fire:\n```');
    expect(fenced).toContain(':fire:');
    expect(fenced).not.toContain('🔥');
    expect(renderToastInlineMarkdown('`:fire:`')).toBe('<code>:fire:</code>');
    expect(replaceToastEmojis('`:fire:`')).toBe('`:fire:`');
    expect(replaceToastEmojis('[api](https://example.com/:key:/info)')).toBe('[api](https://example.com/:key:/info)');
    expect(replaceToastEmojis('Foo::key::bar ::fire:: 12:00:00 :fire::rocket:')).toBe('Foo::key::bar ::fire:: 12:00:00 🔥🚀');
    expect(stripToastMarkdown('[a](https://host/p/:fire:) :rocket:')).toBe('a 🚀');
  });

  it('Cycle 2: ZWJ-графемы, URL со скобками, ReDoS', () => {
    expect(wrapToastEmojiGlyphs('🤦🏽‍♀️')).toBe('🤦🏽‍♀️');
    expect(wrapToastEmojiGlyphs('🤷🏽‍♂️')).toBe('🤷🏽‍♂️');
    expect(wrapToastEmojiGlyphs('👍🏽')).toBe('<span class="toast-emoji">👍🏽</span>');
    expect(wrapToastEmojiGlyphs('CPU 146%')).toBe('CPU 146%');
    expect(wrapToastEmojiGlyphs('скидка 146%')).toBe('скидка 146%');
    expect(renderToastInlineMarkdown('🤦🏽‍♀️ 🤷🏽‍♂️')).toBe('🤦🏽‍♀️ 🤷🏽‍♂️');
    expect(replaceToastEmojis('https://example.com/a(b):fire:')).toBe('https://example.com/a(b):fire:');
    expect(replaceToastEmojis('https://host/(:fire:)')).toBe('https://host/(:fire:)');
    expect(sliceToastText('[a](https://host/(:fire:))', 100)).toBe('[a](https://host/(:fire:))');
    expect(stripToastMarkdown('[a](https://example.com/a(b):fire:) :rocket:')).toBe('a 🚀');
    expect(renderToastInlineMarkdown('[a](https://example.com/a(b):fire:)')).toContain('href="https://example.com/a(b):fire:"');
    const t0 = performance.now();
    sliceToastText('a'.repeat(50000), 100);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});
