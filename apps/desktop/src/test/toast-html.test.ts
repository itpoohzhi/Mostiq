import { describe, expect, it } from 'vitest';
import {
  formatToastTime,
  normalizeToastPayload,
  renderToastHtml,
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
    expect(html).toContain('ops &amp; dev · Инцидент &quot;42&quot;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img ');
  });
});
