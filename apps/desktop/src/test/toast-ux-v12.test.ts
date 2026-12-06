import { afterEach, describe, expect, it, vi } from 'vitest';

const bwCalls: Array<Record<string, unknown>> = [];
const mockWin = {
  loadURL: vi.fn().mockResolvedValue(undefined), setAlwaysOnTop: vi.fn(), setVisibleOnAllWorkspaces: vi.fn(),
  setPosition: vi.fn(), setSize: vi.fn(), showInactive: vi.fn(), focus: vi.fn(), hide: vi.fn(), destroy: vi.fn(),
  isDestroyed: vi.fn(() => false), getContentBounds: vi.fn(() => ({ width: 380, height: 205 })), on: vi.fn(),
  webContents: { on: vi.fn(), setWindowOpenHandler: vi.fn() },
};

vi.mock('electron', () => ({
  app: {
    requestSingleInstanceLock: vi.fn(() => false), quit: vi.fn(), on: vi.fn(),
    whenReady: vi.fn(() => new Promise(() => {})), getName: () => 'MostIQ', getVersion: () => '0.0.0',
  },
  BrowserWindow: vi.fn((opts: Record<string, unknown>) => { bwCalls.push(opts); return mockWin; }),
  ipcMain: { handle: vi.fn() },
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
  session: { defaultSession: {}, fromPartition: vi.fn() },
  shell: { openExternal: vi.fn() },
  screen: {
    getCursorScreenPoint: () => ({ x: 100, y: 100 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }),
  },
}));

const layoutMod = await import('../../electron/toast-layout.mjs');
const mdMod = await import('../../electron/toast-markdown.mjs');
const htmlMod = await import('../../electron/toast-html.mjs');
const mediaMod = await import('../../electron/toast-media.mjs');
const toastMod = await import('../../electron/toast.mjs');
const mainMod = await import('../../electron/main.mjs');
const { CHANNELS } = await import('../../electron/ipc.mjs');

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const makeMainWin = (overrides: { minimized?: boolean; destroyed?: boolean } = {}) => ({
  isDestroyed: vi.fn(() => Boolean(overrides.destroyed)),
  isMinimized: vi.fn(() => Boolean(overrides.minimized)),
  restore: vi.fn(),
  show: vi.fn(),
  focus: vi.fn(),
  webContents: { send: vi.fn() },
});

afterEach(() => {
  toastMod.disposeToast();
  bwCalls.length = 0;
  vi.clearAllMocks();
});

describe('UX-v12 REQ-02: геометрия, масштаб шрифта и раздельная навигация тоста', () => {
  it('computeToastHeight и clampToastFontSize дают точные высоты и зажимают диапазон [12..22]', () => {
    expect(layoutMod.clampToastFontSize(5)).toBe(12);
    expect(layoutMod.clampToastFontSize(30)).toBe(22);
    expect(layoutMod.clampToastFontSize(Number.NaN)).toBe(15);
    expect(layoutMod.clampToastFontSize(null)).toBe(15);
    expect(layoutMod.computeToastHeight(12)).toBe(147);
    expect(layoutMod.computeToastHeight(15)).toBe(165);
    expect(layoutMod.computeToastHeight(22)).toBe(211);
    expect(layoutMod.computeToastHeight(12, { hasAttachments: true })).toBe(165);
    expect(layoutMod.computeToastHeight(15, { hasAttachments: true })).toBe(183);
    expect(layoutMod.computeToastHeight(22, { hasAttachments: true })).toBe(229);
  });

  it('computeToastLayout и hitTestToastTarget различают close, channel и thread', () => {
    const withCh = layoutMod.computeToastLayout({ fontSize: 16, hasChannel: true, channelTextLen: 12 });
    expect(withCh.channelRect).toEqual({ x: 18, y: 74, width: 326, height: 20 });
    expect(layoutMod.hitTestToastTarget({ x: withCh.closeRect.x + 2, y: withCh.closeRect.y + 2 }, withCh)).toBe('close');
    expect(layoutMod.hitTestToastTarget({ x: 24, y: 74 }, withCh)).toBe('channel');
    expect(layoutMod.hitTestToastTarget({ x: 240, y: 74 }, withCh)).toBe('channel');
    expect(layoutMod.hitTestToastTarget({ x: 50, y: 120 }, withCh)).toBe('thread');

    const noCh = layoutMod.computeToastLayout({ hasChannel: false });
    expect(noCh.channelRect).toBeNull();
    expect(layoutMod.hitTestToastTarget({ x: 24, y: 74 }, noCh)).toBe('thread');
  });

  it('renderToastHtml рендерит .toast-channel-row и .toast-thread-row с точным --toast-channel-w', () => {
    const payload = { author_name: 'Иван', channel_name: 'backend', thread_title: 'Релиз `v12`', body: 'Привет' };
    const expectedLayout = htmlMod.resolveToastRenderLayout(payload, { fontSize: 18 });
    const html = htmlMod.renderToastHtml(payload, '', { fontSize: 18 });
    const doc = parse(html);
    expect(doc.querySelector('.toast-channel-row')?.textContent).toBe('#backend');
    expect(doc.querySelector('.toast-thread-row')?.innerHTML).toBe('Релиз <code>v12</code>');
    expect(doc.body.getAttribute('style')).toContain(`--toast-font-size:18px`);
    expect(doc.body.getAttribute('style')).toContain(`--toast-channel-w:${expectedLayout.channelRect!.width}px`);
    expect(htmlMod.formatToastChannelLabel('ЛС')).toBe('ЛС');
    expect(htmlMod.formatToastChannelLabel('#ops')).toBe('#ops');
    expect(htmlMod.formatToastChannelLabel('')).toBe('');
  });
});

describe('UX-v12 REQ-03: Markdown (***bold italic***, CRLF fence, 37 эмодзи, dropUnclosedMarkers)', () => {
  it('обрабатывает ***bold italic*** до ** и *, CRLF в code fence и stripToastMarkdown', () => {
    expect(mdMod.renderToastInlineMarkdown('***важно*** и **жирный** и *курсив*'))
      .toBe('<strong><em>важно</em></strong> и <strong>жирный</strong> и <em>курсив</em>');
    expect(mdMod.stripToastMarkdown('***важно*** **да**')).toBe('важно да');
    expect(mdMod.renderToastInlineMarkdown('```js\r\nconst x = 1;\r\nconst y = 2;\r\n```'))
      .toBe('<code>const x = 1;</code> …');
  });

  it('поддерживает все 37 шорткодов эмодзи', () => {
    const expected: Record<string, string> = {
      '+1': '👍', thumbsup: '👍', thumbup: '👍', like: '👍',
      '-1': '👎', thumbsdown: '👎', heart: '❤️', love: '❤️',
      fire: '🔥', flame: '🔥', eyes: '👀', look: '👀',
      rocket: '🚀', ship: '🚀', white_check_mark: '✅', check: '✅', checkmark: '✅',
      heavy_check_mark: '✔️', done: '✔️', tada: '🎉', party: '🎉',
      clap: '👏', applause: '👏', pray: '🙏', thanks: '🙏',
      thinking_face: '🤔', thinking: '🤔', joy: '😂', lol: '😂',
      '100': '💯', hundred: '💯', salute: '🫡', saluting_face: '🫡',
      '146': '146%', x: '❌', no: '❌', warning: '⚠️',
    };
    expect(Object.keys(expected).length).toBe(37);
    for (const [code, glyph] of Object.entries(expected)) {
      expect(mdMod.renderToastInlineMarkdown(`:${code}:`)).toBe(`<span class="toast-emoji">${glyph}</span>`);
    }
  });

  it('dropUnclosedMarkers очищает незакрытый *** и сохраняет парный; markdown работает в author/thread/body', () => {
    expect(mdMod.dropUnclosedMarkers('текст ***незакрытый')).toBe('текст незакрытый');
    expect(mdMod.dropUnclosedMarkers('***ок*** **хвост')).toBe('***ок*** хвост');
    expect(mdMod.dropUnclosedMarkers('`код` ~~зачерк')).toBe('`код` зачерк');
    const html = htmlMod.renderToastHtml({
      author_name: '**Алиса**',
      channel_name: 'dev',
      thread_title: '***Срочно***',
      body: 'Деплой :rocket: готов',
    });
    const doc = parse(html);
    expect(doc.querySelector('.title strong')?.textContent).toBe('Алиса');
    expect(doc.querySelector('.toast-thread-row strong em')?.textContent).toBe('Срочно');
    expect(doc.querySelector('.text')?.textContent).toContain('🚀');
  });
});

describe('UX-v12 REQ-04: безопасные аватары тоста (loopback data: URI, CSP, fallback)', () => {
  it('fetchToastAvatarDataUrl поддерживает override_icon_url, user_id, allowlist MIME, лимит 512 KiB и timeout', async () => {
    const reqBin = vi.fn().mockResolvedValue({ ok: true, contentType: 'image/png; charset=binary', base64: 'iVBORw0KGgo=' });
    const client = { requestBinary: reqBin };

    const fromOverride = await mediaMod.fetchToastAvatarDataUrl(client, {
      user_id: 'u1', override_icon_url: 'https://cdn.example/bot.png',
    });
    expect(reqBin).toHaveBeenLastCalledWith('/media/proxy-icon?url=https%3A%2F%2Fcdn.example%2Fbot.png');
    expect(fromOverride).toBe('data:image/png;base64,iVBORw0KGgo=');

    const fromUser = await mediaMod.fetchToastAvatarDataUrl(client, { notification: { user_id: 'user_42' } });
    expect(reqBin).toHaveBeenLastCalledWith('/users/user_42/avatar');
    expect(fromUser).toBe('data:image/png;base64,iVBORw0KGgo=');

    for (const mime of ['image/jpeg', 'image/gif', 'image/webp']) {
      reqBin.mockResolvedValueOnce({ ok: true, contentType: mime, base64: 'AAAA' });
      expect(await mediaMod.fetchToastAvatarDataUrl(client, { user_id: 'u1' })).toBe(`data:${mime};base64,AAAA`);
    }

    for (const badMime of ['image/svg+xml', 'text/html', 'application/octet-stream']) {
      reqBin.mockResolvedValueOnce({ ok: true, contentType: badMime, base64: 'AAAA' });
      expect(await mediaMod.fetchToastAvatarDataUrl(client, { user_id: 'u1' })).toBe('');
    }

    reqBin.mockResolvedValueOnce({ ok: true, contentType: 'image/png', base64: 'A'.repeat(512 * 1024 + 1) });
    expect(await mediaMod.fetchToastAvatarDataUrl(client, { user_id: 'u1' })).toBe('');

    const slowClient = { requestBinary: () => new Promise(() => {}) };
    expect(await mediaMod.fetchToastAvatarDataUrl(slowClient, { user_id: 'u1' }, { timeoutMs: 15 })).toBe('');
    expect(mediaMod.hasToastAvatarSource({ override_icon_url: 'http://insecure.test/a.png' })).toBe(false);
  });

  it('renderToastHtml выставляет CSP img-src data:, принимает png, режет svg/https и рендерит инициалы или SVG бота', () => {
    const validPng = 'data:image/png;base64,iVBORw0KGgo=';
    const withImg = htmlMod.renderToastHtml({ author_name: 'Иван Петров', body: 'hi' }, '', { avatarDataUrl: validPng });
    expect(withImg).toContain("content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\"");
    expect(withImg).toContain(`<img class="toast-avatar-img" src="${validPng}" alt="">`);

    const badSvg = htmlMod.renderToastHtml({ author_name: 'Иван Петров', body: 'hi' }, '', {
      avatarDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
    });
    expect(badSvg).toContain("content=\"default-src 'none'; style-src 'unsafe-inline'\"");
    expect(badSvg).not.toContain('<img ');
    expect(badSvg).not.toContain('<svg ');
    expect(badSvg).toContain('<span class="toast-avatar-initials">ИП</span>');

    const badUrl = htmlMod.renderToastHtml({ author_name: 'Иван', body: 'hi' }, '', {
      avatarDataUrl: 'https://evil.example/a.png',
    });
    expect(badUrl).not.toContain('https://evil.example');
    expect(badUrl).not.toContain('<img ');

    const botHtml = htmlMod.renderToastHtml({ author_name: 'Deploy Bot', is_bot: true, body: 'ok' });
    expect(botHtml).toContain('<svg class="toast-avatar-bot"');
    expect(botHtml).toContain('currentColor');
    expect(botHtml).not.toContain('<img ');
    expect(botHtml).not.toMatch(/https?:\/\//);
  });
});

describe('UX-v12 REQ-10: клики по каналу/треду, настройки шрифта и безопасность окна тоста', () => {
  it('sanitizeClickTarget и sanitizeChannelClickTarget обрабатывают thread и channel-only с post_id', () => {
    expect(htmlMod.sanitizeClickTarget({}, { thread_id: 'th_1', channel_id: 'ch_1', post_id: 'p_1' }))
      .toEqual({ kind: 'thread', thread_id: 'th_1', channel_id: 'ch_1', post_id: 'p_1' });
    expect(htmlMod.sanitizeClickTarget({}, { channel_id: 'ch_only', post_id: 'p_9' }))
      .toEqual({ kind: 'channel', channel_id: 'ch_only', post_id: 'p_9' });
    expect(htmlMod.sanitizeClickTarget({}, { channel_id: 'https://evil' })).toBeNull();
    expect(htmlMod.sanitizeChannelClickTarget({}, { click_channel: { channel_id: 'ch_2' } }))
      .toEqual({ kind: 'channel', channel_id: 'ch_2' });
    expect(htmlMod.sanitizeChannelClickTarget({}, { channel_id: '../bad' })).toBeNull();
  });

  it('handleToastNavigate поддерживает ui.navigate_channel и ui.navigate_thread с валидацией ID', () => {
    const win = makeMainWin({ minimized: true });
    expect(mainMod.handleToastNavigate({ kind: 'channel', channel_id: 'ch_5', post_id: 'p_7' }, win)).toBe(true);
    expect(win.restore).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).toHaveBeenLastCalledWith(CHANNELS.event, {
      type: 'ui.navigate_channel', channel_id: 'ch_5', post_id: 'p_7',
    });

    expect(mainMod.handleToastNavigate({ kind: 'channel', channel_id: 'bad/id' }, win)).toBe(false);
    expect(mainMod.handleToastNavigate({ kind: 'thread', thread_id: 'th_5', channel_id: 'ch_5', post_id: 'p_8' }, win)).toBe(true);
    expect(win.webContents.send).toHaveBeenLastCalledWith(CHANNELS.event, {
      type: 'ui.navigate_thread', thread_id: 'th_5', channel_id: 'ch_5', post_id: 'p_8',
    });
  });

  it('handleCoreEvent обновляет cachedToastFontSize по settings.updated и грузит аватар для user_id', async () => {
    const mainWin = makeMainWin();
    mainMod.handleCoreEvent({
      event: 'settings.updated',
      data: JSON.stringify({ scope: 'notifications', settings: { toast_font_size: 19 } }),
    }, { win: mainWin });
    expect(mainMod.getCachedToastFontSize()).toBe(19);

    const mockClient = {
      requestBinary: vi.fn().mockResolvedValue({ ok: true, contentType: 'image/png', base64: 'iVBORw0KGgo=' }),
    };
    const pending = mainMod.handleCoreEvent({
      event: 'notification.created',
      data: JSON.stringify({
        type: 'notification.created',
        notification: { user_id: 'u_9', author_name: 'Анна', channel_name: 'ops', thread_id: 'th_9', channel_id: 'ch_9', body: 'Тест' },
      }),
    }, { win: mainWin, client: mockClient });
    await pending;
    expect(mockClient.requestBinary).toHaveBeenCalledWith('/users/u_9/avatar');
    expect(mockWin.setSize).toHaveBeenCalledWith(layoutMod.TOAST_WIDTH, htmlMod.resolveToastRenderLayout({ user_id: 'u_9', channel_id: 'ch_9', channel_name: 'backend', body: 'Тест' }, { fontSize: 19 }).height, false);
    const loadedUrl = decodeURIComponent(String(mockWin.loadURL.mock.calls.at(-1)?.[0] ?? ''));
    expect(loadedUrl).toContain('data:image/png;base64,iVBORw0KGgo=');
    expect(loadedUrl).toContain('--toast-font-size:19px');
  });

  it('handleToastInputEvent маршрутизирует клики close/channel/thread/right-click и BrowserWindow включает acceptFirstMouse', async () => {
    const onClick = vi.fn();
    await toastMod.showNotificationToast({
      author_name: 'Боб', channel_name: 'backend', thread_title: 'Инцидент',
      thread_id: 'th_10', channel_id: 'ch_10', body: 'Текст',
    }, { onClick, fontSize: 15 });

    expect(bwCalls[0]).toMatchObject({
      acceptFirstMouse: true,
      focusable: false,
      webPreferences: expect.objectContaining({
        contextIsolation: true, sandbox: true, nodeIntegration: false, javascript: false,
      }),
    });

    // Клик по пилюле канала -> channel
    toastMod.handleToastInputEvent(mockWin, { type: 'mouseUp', button: 'left', x: 24, y: 74 });
    expect(onClick).toHaveBeenLastCalledWith({ kind: 'channel', channel_id: 'ch_10' });

    // Клик по области треда -> thread
    await toastMod.showNotificationToast({
      author_name: 'Боб', channel_name: 'backend', thread_id: 'th_10', channel_id: 'ch_10', body: 'Текст',
    }, { onClick });
    toastMod.handleToastInputEvent(mockWin, { type: 'mouseUp', button: 'left', x: 100, y: 130 });
    expect(onClick).toHaveBeenLastCalledWith({ kind: 'thread', thread_id: 'th_10', channel_id: 'ch_10' });

    // Клик по крестику и правый клик -> dismiss без навигации
    onClick.mockClear();
    await toastMod.showNotificationToast({
      author_name: 'Боб', channel_name: 'backend', thread_id: 'th_10', channel_id: 'ch_10', body: 'Текст',
    }, { onClick });
    toastMod.handleToastInputEvent(mockWin, { type: 'mouseUp', button: 'left', x: 360, y: 14 });
    expect(onClick).not.toHaveBeenCalled();

    await toastMod.showNotificationToast({
      author_name: 'Боб', channel_name: 'backend', thread_id: 'th_10', channel_id: 'ch_10', body: 'Текст',
    }, { onClick });
    toastMod.handleToastInputEvent(mockWin, { type: 'mouseUp', button: 'right', x: 100, y: 130 });
    expect(onClick).not.toHaveBeenCalled();
  });
});
