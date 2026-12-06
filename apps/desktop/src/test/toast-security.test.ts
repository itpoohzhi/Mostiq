import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  getContentBounds: vi.fn(() => ({ width: 380, height: 172 })),
  on: vi.fn(),
  webContents: {
    on: vi.fn(),
    setWindowOpenHandler: vi.fn(),
  },
};

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: vi.fn(() => false),
    quit: vi.fn(),
    on: vi.fn(),
    whenReady: vi.fn(() => new Promise(() => {})),
    getName: () => 'MostIQ',
    getVersion: () => '0.0.0',
  },
  BrowserWindow: vi.fn(() => mockWin),
  ipcMain: { handle: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
  session: { defaultSession: {}, fromPartition: vi.fn() },
  shell: { openExternal: vi.fn() },
  screen: {
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
  },
}));

const toast = await import('../../electron/toast.mjs');
const mainMod = await import('../../electron/main.mjs');
const { CHANNELS } = await import('../../electron/ipc.mjs');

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
    expect(emptyFallback.title).toBe('MostIQ');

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
    const silentPayload = {
      reason: 'default_silent',
      default_silent: true,
      author_name: 'Bob',
      channel_name: 'eng',
      thread_title: 'Релиз',
      body: 'Обычное сообщение в канале',
    };
    const shownDefaultSilent = await toast.showNotificationToast(silentPayload);
    expect(toast.shouldNotify({ reason: 'default_silent', default_silent: true })).toBe(true);
    expect(toast.shouldNotify({ shouldNotify: false })).toBe(false);
    expect(toast.shouldNotify({ suppressed: true })).toBe(false);
    expect(shownDefaultSilent).toBe(true);
    expect(mockWin.showInactive).toHaveBeenCalled();
    expect(toast.normalizeToastPayload(silentPayload).play_sound).toBe(false);
    expect(toast.shouldNotify({ reason: 'mention', default_silent: false })).toBe(true);
    expect(toast.shouldNotify({ reason: 'alert', default_silent: true })).toBe(true);
  });

  it('регрессии rework: пустые body/text не перекрывают message, строковый event + data, channel-only click -> kind: channel', () => {
    const fallbackToMsg = toast.normalizeToastPayload({ body: '', text: '   ', message: 'Важный текст' });
    expect(fallbackToMsg.body).toBe('Важный текст');
    const fallbackToText = toast.normalizeToastPayload({ body: '  ', text: 'Из text', message: 'Из message' });
    expect(fallbackToText.body).toBe('Из text');

    const sseStyle = toast.normalizeToastPayload({
      event: 'notification.created',
      data: { author_name: 'Ольга', channel_name: 'ops', body: 'Алерт', thread_id: 'th_9', channel_id: 'ch_2' },
    });
    expect(sseStyle.title).toBe('Ольга · ops');
    expect(sseStyle.body).toBe('Алерт');
    expect(sseStyle.click).toEqual({ kind: 'thread', thread_id: 'th_9', channel_id: 'ch_2' });
    expect(toast.unwrap({ notification: ['not-obj'], event: 'notification.created', data: { body: 'ok' } })).toEqual({ body: 'ok' });

    const channelOnly = toast.normalizeToastPayload({ channel_id: 'ch_only', body: 'Без треда' });
    expect(channelOnly.click).toEqual({ kind: 'channel', channel_id: 'ch_only' });
  });
});

function makeMainWin(overrides: { minimized?: boolean; destroyed?: boolean } = {}) {
  return {
    isDestroyed: vi.fn(() => Boolean(overrides.destroyed)),
    isMinimized: vi.fn(() => Boolean(overrides.minimized)),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    webContents: { send: vi.fn() },
  };
}

describe('W20 main.mjs toast onClick -> ui.navigate_thread и side-panel.css', () => {
  it('handleCoreEvent при notification.created передаёт onClick, поднимает mainWindow и шлёт ui.navigate_thread', async () => {
    const mainWin = makeMainWin({ minimized: true });
    const payload = {
      type: 'notification.created',
      event: { thread_id: 'th_77', channel_id: 'ch_88', author_name: 'Анна', channel_name: 'ops', body: 'Сбой' },
    };
    mainMod.handleCoreEvent({ event: 'notification.created', data: JSON.stringify(payload) }, { win: mainWin });
    await Promise.resolve();
    expect(mockWin.showInactive).toHaveBeenCalledTimes(1);

    const clicked = toast.handleToastClick();
    expect(clicked).toEqual({ kind: 'thread', thread_id: 'th_77', channel_id: 'ch_88' });
    expect(mainWin.restore).toHaveBeenCalledTimes(1);
    expect(mainWin.show).toHaveBeenCalledTimes(1);
    expect(mainWin.focus).toHaveBeenCalledTimes(1);
    expect(mainWin.webContents.send).toHaveBeenLastCalledWith(CHANNELS.event, {
      type: 'ui.navigate_thread',
      thread_id: 'th_77',
      channel_id: 'ch_88',
    });
  });

  it('handleToastNavigate валидирует { kind: thread, thread_id }, санитизирует channel_id и учитывает состояние окна', () => {
    const win = makeMainWin({ minimized: false });
    expect(mainMod.handleToastNavigate(null, win)).toBe(false);
    expect(mainMod.handleToastNavigate({ kind: 'external', thread_id: 'th_1' }, win)).toBe(false);
    expect(mainMod.handleToastNavigate({ kind: 'thread', thread_id: '' }, win)).toBe(false);
    expect(mainMod.handleToastNavigate({ kind: 'thread', thread_id: 'https://evil.test/x' }, win)).toBe(false);
    expect(mainMod.handleToastNavigate({ kind: 'thread', thread_id: '../etc/passwd' }, win)).toBe(false);
    expect(win.show).not.toHaveBeenCalled();
    expect(win.webContents.send).not.toHaveBeenCalled();

    expect(mainMod.handleToastNavigate({ kind: 'thread', thread_id: 'th_42', channel_id: 'https://evil' }, win)).toBe(true);
    expect(win.restore).not.toHaveBeenCalled();
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).toHaveBeenCalledWith(CHANNELS.event, {
      type: 'ui.navigate_thread',
      thread_id: 'th_42',
      channel_id: '',
    });

    const dead = makeMainWin({ destroyed: true });
    expect(mainMod.handleToastNavigate({ kind: 'thread', thread_id: 'th_42', channel_id: 'ch_1' }, dead)).toBe(false);
    expect(dead.webContents.send).not.toHaveBeenCalled();
  });

  it('handleCoreEvent показывает тост без звука при default_silent и рендерит .toast-nav/.title/.text с XSS-экранированием', async () => {
    const mainWin = makeMainWin();
    const silent = {
      type: 'notification.created',
      default_silent: true,
      reason: 'default_silent',
      thread_id: 'th_1',
      channel_name: 'eng <b/>',
      thread_title: 'Деплой',
      author_name: 'Alice <script>',
      body: 'Текст <img src=x onerror=alert(1)>',
    };
    mainMod.handleCoreEvent({ event: 'notification.created', data: JSON.stringify(silent) }, { win: mainWin });
    await Promise.resolve();
    expect(mockWin.showInactive).toHaveBeenCalled();
    expect(toast.normalizeToastPayload(silent).play_sound).toBe(false);
    expect(toast.normalizeToastPayload({ ...silent, play_sound: true }).play_sound).toBe(false);
    expect(toast.normalizeToastPayload({ default_silent: true, play_sound: true, thread_id: 'th_1' }).play_sound).toBe(false);
    expect(toast.normalizeToastPayload({ reason: 'DEFAULT_SILENT', play_sound: true, thread_id: 'th_1' }).play_sound).toBe(false);
    expect(toast.normalizeToastPayload({ default_silent: true, reason: 'mention', play_sound: true, thread_id: 'th_1' }).play_sound).toBe(true);
    const html = toast.buildToastHtml(silent);
    expect(html).toContain('class="toast-silent"');
    expect(html).toContain('<div class="toast-nav"><div class="toast-channel-row" data-action="open-channel" data-testid="toast-channel-row">#eng &lt;b/&gt;</div><div class="toast-thread-row" data-testid="toast-thread-row">Деплой</div></div>');
    expect(html).toContain('<div class="toast-close" aria-hidden="true">×</div>');
    expect(html).toContain('<div class="title" data-testid="toast-title">Alice &lt;script&gt;</div>');
    expect(html).toContain('<div class="text">Текст &lt;img src=x onerror=alert(1)&gt;</div>');
    expect(html).not.toContain('<script>');
  });

  it('side-panel.css содержит стили thread-chat и tech-details без сырых hex/rgb и в пределах 295 LOC', () => {
    const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../side-panel.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css.split('\n').length).toBeLessThanOrEqual(295);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
    for (const sel of ['.thread-chat-panel', 'min(40vh, 360px)', '.thread-chat-messages', '.thread-chat-panel.is-llm-disabled', '.thread-chat-actions', '.tech-details-backdrop', '.tech-details-dialog']) {
      expect(css).toContain(sel);
    }
  });
});
