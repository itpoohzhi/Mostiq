import { afterEach, describe, expect, it, vi } from 'vitest';

const mockWin = {
  loadURL: vi.fn().mockResolvedValue(undefined),
  setAlwaysOnTop: vi.fn(),
  setVisibleOnAllWorkspaces: vi.fn(),
  setPosition: vi.fn(),
  showInactive: vi.fn(),
  focus: vi.fn(),
  hide: vi.fn(),
  destroy: vi.fn(),
  isDestroyed: vi.fn(() => false),
  on: vi.fn(),
  webContents: {
    on: vi.fn(),
    setWindowOpenHandler: vi.fn(),
  },
};

vi.mock('electron', () => ({
  BrowserWindow: vi.fn(() => mockWin),
  screen: {
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
  },
}));

const toast = await import('../../electron/toast.mjs');

afterEach(() => {
  toast.disposeToast();
  vi.clearAllMocks();
});

describe('W08 toast-security.mjs', () => {
  it('unwrap поддерживает { event }, { notification }, { data } и плоский объект', () => {
    expect(toast.unwrap({ notification: { author_name: 'Анна', channel_name: 'dev' } }).author_name).toBe('Анна');
    expect(toast.unwrap({ event: { author_name: 'Борис', channel_name: 'ops' } }).author_name).toBe('Борис');
    expect(toast.unwrap({ data: { author_name: 'Вера', channel_name: 'qa' } }).author_name).toBe('Вера');
    expect(toast.unwrap({ author_name: 'Глеб', channel_name: 'core' }).author_name).toBe('Глеб');
  });

  it('принимает как play_sound, так и playSound', () => {
    expect(toast.normalizeToastPayload({ play_sound: true }).play_sound).toBe(true);
    expect(toast.normalizeToastPayload({ playSound: true }).play_sound).toBe(true);
    expect(toast.normalizeToastPayload({ event: { play_sound: true } }).play_sound).toBe(true);
    expect(toast.normalizeToastPayload({ data: { playSound: true } }).play_sound).toBe(true);
    expect(toast.normalizeToastPayload({ title: 'x' }).play_sound).toBe(false);
  });

  it('собирает title из author + channel и поддерживает attachments/thread fallback', () => {
    const full = toast.normalizeToastPayload({
      event: { author_name: 'Иван', channel_name: 'backend', thread_title: 'Релиз 2.0', message: 'Готово' },
    });
    expect(full.title).toBe('Иван · backend');
    expect(full.body).toBe('Готово');
    expect(full.thread_title).toBe('Релиз 2.0');

    const onlyChannel = toast.normalizeToastPayload({ channel_name: 'alerts', message: 'CPU 90%' });
    expect(onlyChannel.title).toBe('alerts');

    const emptyFallback = toast.normalizeToastPayload({});
    expect(emptyFallback.title).toBe('Mostiq');

    const attNames = toast.normalizeToastPayload({
      author_name: 'Мария',
      attachments: [{ name: 'spec.pdf' }, { filename: 'trace.log' }],
    });
    expect(attNames.body).toBe('spec.pdf, trace.log');

    const attCount = toast.normalizeToastPayload({ attachment_count: 3 });
    expect(attCount.body).toBe('Вложения: 3');
  });

  it('экранирует XSS/HTML после code-point-safe обрезки, не ломая surrogate emoji на границе 120/400', () => {
    const titlePrefix = 'A'.repeat(119);
    const normTitle = toast.normalizeToastPayload({ author_name: `${titlePrefix}😀<img src=x onerror=alert(1)>` });
    expect(Array.from(normTitle.title).length).toBe(120);
    expect(normTitle.title.endsWith('😀')).toBe(true);
    expect(normTitle.title).not.toContain('�');

    const bodyPrefix = 'B'.repeat(398);
    const rawBody = `${bodyPrefix}&😀<img src=x onerror=alert(1)><script>evil()</script>`;
    const html = toast.buildToastHtml({ author_name: 'User', channel_name: 'sec', message: rawBody });
    expect(html).toContain('&amp;😀');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('onerror=');

    const xssHtml = toast.buildToastHtml({
      author_name: '<script>alert(1)</script>',
      channel_name: '<img src=x onerror=alert(2)>',
      thread_title: '<svg onload=alert(3)>',
      message: '<a href="https://evil.test" onclick="steal()">click</a>',
    });
    expect(xssHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(xssHtml).toContain('&lt;img src=x onerror=alert(2)&gt;');
    expect(xssHtml).toContain('&lt;svg onload=alert(3)&gt;');
    expect(xssHtml).toContain('&lt;a href=&quot;https://evil.test&quot;');
    expect(xssHtml).not.toContain('<img ');
    expect(xssHtml).not.toContain('<script>');
    expect(xssHtml).not.toContain('<svg ');
  });

  it('click payload содержит только validated internal IDs, без URL/HTML из тела', async () => {
    const onClick = vi.fn();
    const shown = await toast.showNotificationToast({
      event: {
        thread_id: 'th_123',
        channel_id: 'ch_456',
        author_name: 'Алиса',
        channel_name: 'general',
        body: 'https://evil.example/phish <img onerror=alert(1)>',
        click: { kind: 'external', url: 'https://evil.example/phish', thread_id: 'th_123', channel_id: 'ch_456' },
      },
    }, { onClick });
    expect(shown).toBe(true);
    expect(mockWin.showInactive).toHaveBeenCalledTimes(1);
    expect(mockWin.focus).not.toHaveBeenCalled();

    const target = toast.handleToastClick();
    expect(target).toEqual({ kind: 'thread', thread_id: 'th_123', channel_id: 'ch_456' });
    expect(onClick).toHaveBeenCalledWith({ kind: 'thread', thread_id: 'th_123', channel_id: 'ch_456' });

    const bad = toast.normalizeToastPayload({
      thread_id: 'https://evil.example/redirect',
      channel_id: '../etc/passwd',
    });
    expect(bad.click).toBeNull();
  });

  it('не показывает системный тост при default_silent === true без mention/alert', async () => {
    expect(toast.shouldNotify({ event: { default_silent: true, reason: 'thread' }, reason: 'default_silent' })).toBe(false);
    expect(toast.shouldNotify({ event: { default_silent: true, reason: 'mention' }, reason: 'mention_override' })).toBe(true);
    expect(toast.shouldNotify({ event: { default_silent: false, reason: 'alert' }, reason: 'alert_channel' })).toBe(true);

    const res = await toast.showNotificationToast({ event: { default_silent: true, reason: 'thread', body: 'hi' }, reason: 'default_silent' });
    expect(res).toBe(false);
    expect(mockWin.showInactive).not.toHaveBeenCalled();
  });
});
