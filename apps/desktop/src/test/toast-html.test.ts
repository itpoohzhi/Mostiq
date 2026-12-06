import { describe, expect, it } from 'vitest';
import {
  TOAST_BASE_CSS,
  formatToastTime,
  normalizeToastPayload,
  renderToastHtml,
  stripToastMarkdown,
} from '../../electron/toast-html.mjs';

describe('toast-html (REQ-07)', () => {
  it('formats same-day as HH:MM and past days as DD.MM HH:MM; hides empty timestamp', () => {
    const now = new Date(2026, 11, 3, 15, 30, 0).getTime();
    const sameDay = new Date(2026, 11, 3, 9, 5, 0).getTime();
    const prevDay = new Date(2026, 11, 2, 18, 42, 0).getTime();
    expect(formatToastTime(sameDay, now)).toBe('09:05');
    expect(formatToastTime(prevDay, now)).toBe('02.12 18:42');
    expect(formatToastTime(0, now)).toBe('');
    expect(formatToastTime(Number.NaN, now)).toBe('');
  });

  it('renders close icon, time, extra reply count and escapes all fields cleanly', () => {
    const now = new Date(2026, 11, 3, 15, 30, 0).getTime();
    const sameDay = new Date(2026, 11, 3, 14, 22, 0).getTime();
    const payload = normalizeToastPayload({
      reason: 'mention',
      author_name: 'Анна <script>',
      channel_name: 'ops & dev',
      thread_title: 'Инцидент "42"',
      message: 'Смотри <img src=x>',
      created_at: sameDay,
      reply_count: 6,
    }, { now });
    expect(payload.time_label).toBe('14:22');
    expect(payload.reply_count).toBe(6);

    const html = renderToastHtml(payload, ':root { --toast-close-fg: var(--toast-muted); }', { now });
    expect(html).toContain('<div class="toast-close" aria-hidden="true">×</div>');
    expect(html).toContain('<span class="toast-time">14:22</span>');
    expect(html).toContain('<div class="extra">Ответов: 6</div>');
    expect(html).toContain('Анна &lt;script&gt;');
    expect(html).toContain('<div class="toast-nav">');
    expect(html).toContain('<div class="toast-channel-row" data-action="open-channel" data-testid="toast-channel-row">#ops &amp; dev</div>');
    expect(html).toContain('<div class="toast-thread-row" data-testid="toast-thread-row">Инцидент &quot;42&quot;</div>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img ');
  });

  it('C-28: renders inline markdown (bold, italic, strike, code, mention, emoji), blocks javascript/file links and strips markdown', () => {
    const now = new Date(2026, 11, 3, 15, 30, 0).getTime();
    const payload = normalizeToastPayload({
      reason: 'mention',
      author_name: 'Алексей',
      channel_name: 'ops',
      thread_title: '**Алерт** `prod`',
      message: '**bold** *it* ~~del~~ `code` @alexey :rocket: [bad](javascript:alert(1)) [local](file:///etc/passwd) [ok](https://example.com)',
      created_at: now,
    }, { now });
    const html = renderToastHtml(payload, '', { now });
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>it</em>');
    expect(html).toContain('<del>del</del>');
    expect(html).toContain('<code>code</code>');
    expect(html).toContain('class="toast-mention"');
    expect(html).toContain('🚀');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('file:///');
    expect(html).toContain('example.com');
    expect(stripToastMarkdown('**Привет** [док](https://a.ru) `x`')).toBe('Привет док x');
  });

  it('renders _italic_, # heading, bullet lines and markdown in toast-nav thread pill', () => {
    const now = new Date(2026, 11, 3, 15, 30, 0).getTime();
    const html = renderToastHtml({
      reason: 'alert',
      author_name: 'Proxy alerts',
      channel_name: 'GD-WebAccess-alerts',
      thread_title: '**[FIRING]** `WebAccess`',
      message: '# Заголовок\n- пункт _важный_',
      created_at: now,
    }, '', { now });
    expect(html).toContain('<div class="toast-channel-row" data-action="open-channel" data-testid="toast-channel-row">#GD-WebAccess-alerts</div>');
    expect(html).toContain('<div class="toast-thread-row" data-testid="toast-thread-row"><strong>[FIRING]</strong> <code>WebAccess</code></div>');
    expect(html).toContain('<strong>Заголовок</strong><br>• пункт <em>важный</em>');
  });
});

describe('toast-html REQ-01 v10: анатомия и CSS (T-GUI-01.1/01.3/01.4, T-GUI-00.1)', () => {
  const now = new Date(2026, 11, 3, 15, 30, 0).getTime();
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

  it('01.1: Markdown в author_name/body даёт strong, em, code, a и маркер списка', () => {
    const html = renderToastHtml({
      author_name: 'Proxy alerts',
      body: '**A** *b* `c` [L](https://x.y) - item',
    }, '', { now });
    expect(html).toContain('<strong>A</strong>');
    expect(html).toContain('<em>b</em>');
    expect(html).toContain('<code>c</code>');
    expect(html).toMatch(/<a [^>]*>L<\/a>/);
    expect(html).toContain('• item');
  });

  it('01.3: .toast-time — потомок .toast-bottom, а .toast-top содержит только .reason', () => {
    const created = new Date(2026, 11, 3, 14, 22, 0).getTime();
    const doc = parse(renderToastHtml({
      reason: 'alert', author_name: 'Proxy alerts', channel_name: 'ops',
      message: 'text', created_at: created, reply_count: 3,
    }, '', { now }));
    const time = doc.querySelector('.toast-time');
    expect(time).not.toBeNull();
    expect(time?.closest('.toast-bottom')).not.toBeNull();
    expect(doc.querySelector('.toast-top .toast-time')).toBeNull();
    const top = doc.querySelector('.toast-top');
    expect(top?.children.length).toBe(1);
    expect(top?.firstElementChild?.classList.contains('reason')).toBe(true);
  });

  it('00.1: TOAST_BASE_CSS без литералов цвета (#hex, rgb(), rgba())', () => {
    expect(TOAST_BASE_CSS).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it('01.4: CSS .title переносится в две строки, .text line-clamp 3, .text a pointer-events:none', () => {
    const rule = (sel: string) => {
      const m = TOAST_BASE_CSS.match(new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
      return m?.[1] ?? '';
    };
    expect(rule('.title')).toMatch(/white-space:\s*normal/);
    expect(rule('.title')).toMatch(/-webkit-line-clamp:\s*2/);
    expect(rule('.toast-nav')).toMatch(/flex-direction:\s*column/);
    expect(rule('.text')).toMatch(/-webkit-line-clamp:\s*3/);
    expect(TOAST_BASE_CSS).toMatch(/\.text a[^{]*\{[^}]*pointer-events:\s*none/);
  });

  it('F-103: reply_count нормализуется и экранируется (валидное число видно, мусор скрыт, нет сырых < >)', () => {
    const extra = (reply_count: unknown) => {
      const html = renderToastHtml({ author_name: 'A', body: 'text', reply_count }, '', { now: 0 });
      return { html, extra: new DOMParser().parseFromString(html, 'text/html').querySelector('.extra')?.textContent ?? null };
    };
    expect(extra('5').extra).toBe('Ответов: 5');
    expect(extra(NaN).extra).toBeNull();
    expect(extra(Infinity).extra).toBeNull();
    const evil = extra('<img src=x>');
    expect(evil.extra).toBeNull();
    expect(evil.html).not.toContain('<img');
  });
});
