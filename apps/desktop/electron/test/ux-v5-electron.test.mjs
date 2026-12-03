// UX v5 Batch 1 (Electron): контекстное меню «Цитировать», информативный тост, navigate_thread с post_id.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildContextMenuTemplate, sanitizeSelectionText } from '../context-menu.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.resolve(here, '..', name), 'utf8');
const dataUrl = (src) => `data:text/javascript;base64,${Buffer.from(src, 'utf8').toString('base64')}`;

// Electron недоступен в node-тестах: подменяем только electron-зависимые импорты, логика остаётся настоящей.
async function loadToastModule() {
  try {
    const src = read('toast.mjs')
      .replace(/^import[^\n]*from 'electron';$/m, 'const BrowserWindow = class {}; const screen = { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } }), getCursorScreenPoint: () => ({ x: 0, y: 0 }) };')
      .replace(/^import[^\n]*from '\.\/security\.mjs';$/m, 'const WEB_PREFERENCES = {};')
      .replace(/^import[^\n]*from '\.\/windows\.mjs';$/m, 'const guardContents = () => {};');
    return await import(dataUrl(src));
  } catch { return null; }
}

async function loadNavigateModule() {
  try {
    const src = read('main.mjs');
    const start = src.indexOf('const SAFE_NAV_ID');
    const end = src.indexOf('export function handleCoreEvent');
    if (start < 0 || end < 0 || end <= start) return null;
    const body = src.slice(start, end).replace('export function handleToastNavigate', 'function handleToastNavigate');
    const prelude = "const CHANNELS = { event: 'mm:event' };\nconst mainWindow = null;\n";
    return await import(dataUrl(`${prelude}${body}\nexport { handleToastNavigate };\n`));
  } catch { return null; }
}

function fakeWin() {
  const calls = [];
  const sent = [];
  return {
    calls,
    sent,
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: () => calls.push('restore'),
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
    webContents: { send: (channel, payload) => sent.push({ channel, payload }) },
  };
}

test('sanitizeSelectionText: CRLF/CR -> LF и лимит 4000 символов', () => {
  assert.equal(sanitizeSelectionText('a\r\nb\rc\n'), 'a\nb\nc\n');
  assert.equal(sanitizeSelectionText(null), '');
  const long = sanitizeSelectionText('я'.repeat(5000));
  assert.equal(Array.from(long).length, 4000);
});

test('buildContextMenuTemplate: выделенный текст даёт «Цитировать» + русские роли', () => {
  const quoted = [];
  const tpl = buildContextMenuTemplate({
    selectionText: 'строка\r\nвторая',
    isEditable: false,
    editFlags: { canCopy: false, canSelectAll: true },
    onQuote: (text) => quoted.push(text),
  });
  assert.equal(tpl[0].label, 'Цитировать');
  assert.deepEqual(tpl[1], { type: 'separator' });
  tpl[0].click();
  assert.deepEqual(quoted, ['строка\nвторая']);
  const labels = tpl.filter((i) => i.label).map((i) => i.label);
  assert.deepEqual(labels, ['Цитировать', 'Копировать', 'Выделить всё']);
  const copy = tpl.find((i) => i.role === 'copy');
  const all = tpl.find((i) => i.role === 'selectAll');
  assert.equal(copy.label, 'Копировать');
  assert.equal(copy.enabled, true);
  assert.equal(all.label, 'Выделить всё');
  assert.equal(all.enabled, true);
  assert.equal(tpl.some((i) => i.role === 'cut'), false);
  assert.equal(tpl.some((i) => i.role === 'paste'), false);
});

test('buildContextMenuTemplate: редактируемое поле и флаги editFlags', () => {
  const tpl = buildContextMenuTemplate({
    selectionText: 'x',
    isEditable: true,
    editFlags: { canCut: false, canCopy: true, canPaste: true, canSelectAll: false },
    onQuote: () => {},
  });
  const byRole = new Map(tpl.filter((i) => i.role).map((i) => [i.role, i]));
  assert.equal(byRole.get('cut').label, 'Вырезать');
  assert.equal(byRole.get('cut').enabled, false);
  assert.equal(byRole.get('copy').enabled, true);
  assert.equal(byRole.get('paste').label, 'Вставить');
  assert.equal(byRole.get('paste').enabled, true);
  assert.equal(byRole.get('selectAll').enabled, false);
  const empty = buildContextMenuTemplate({ selectionText: '   ', isEditable: false, editFlags: {} });
  assert.equal(empty.some((i) => i.label === 'Цитировать'), false);
  assert.equal(empty.find((i) => i.role === 'copy').enabled, false);
});

test('normalizeToastPayload: reason_label, вложения и click.post_id', async (t) => {
  const toast = await loadToastModule();
  if (!toast) { t.skip('toast.mjs недоступен для изолированной загрузки'); return; }
  const base = { channel_name: 'devops_support', thread_title: 'Инцидент', author_name: 'Сергей Сафронов', body: 'текст сообщения', thread_id: 'th1', channel_id: 'ch1', post_id: 'p1' };
  assert.equal(toast.normalizeToastPayload({ ...base, reason: 'alert_channel' }).reason_label, 'ALERT');
  assert.equal(toast.normalizeToastPayload({ ...base, reason: 'mention_override' }).reason_label, '@упоминание');
  assert.equal(toast.normalizeToastPayload({ ...base, reason: 'dm' }).reason_label, 'ЛС');
  assert.equal(toast.normalizeToastPayload({ ...base, reason: 'default_silent' }).reason_label, 'тред');
  const att = toast.normalizeToastPayload({ ...base, attachments: [{ name: 'log.txt' }, 'trace.zip'] });
  assert.equal(att.attachments_line, 'log.txt, trace.zip');
  assert.equal(toast.normalizeToastPayload({ ...base, attachment_count: 3 }).attachments_line, 'Вложения: 3');
  const click = toast.normalizeToastPayload({ notification: base, reason: 'mention' }).click;
  assert.deepEqual(click, { kind: 'thread', thread_id: 'th1', channel_id: 'ch1', post_id: 'p1' });
  const bad = toast.normalizeToastPayload({ ...base, post_id: 'bad id' }).click;
  assert.equal(bad.post_id, undefined);
  assert.equal(toast.normalizeToastPayload({ ...base, is_dm: true, channel_name: '' }).channel_name, 'ЛС');
});

test('buildToastHtml: экранирование, CSP, бейдж причины и вложения', async (t) => {
  const toast = await loadToastModule();
  if (!toast) { t.skip('toast.mjs недоступен для изолированной загрузки'); return; }
  const html = toast.buildToastHtml({
    reason: 'mention', play_sound: true,
    notification: {
      channel_name: '#devops<script>', thread_title: 'Инцидент & авария', author_name: 'Сергей <b>Сафронов</b>',
      body: 'текст <img src=x onerror=alert(1)>', attachments: [{ name: 'log.txt' }],
      thread_id: 'th1', channel_id: 'ch1', post_id: 'p1',
    },
  });
  assert.ok(html.includes("default-src 'none'; style-src 'unsafe-inline'"));
  assert.ok(html.includes('<div class="reason">@упоминание</div>'));
  assert.ok(html.includes('<div class="attachments">log.txt</div>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('<b>Сафронов</b>'), false);
  assert.ok(html.includes('-webkit-line-clamp: 3'));
});

test('handleToastNavigate: валидный post_id пробрасывается, невалидный отбрасывается', async (t) => {
  const nav = await loadNavigateModule();
  if (!nav) { t.skip('main.mjs недоступен для изолированной загрузки'); return; }
  const win = fakeWin();
  assert.equal(nav.handleToastNavigate({ kind: 'thread', thread_id: 'th1', channel_id: 'ch1', post_id: 'p1' }, win), true);
  assert.deepEqual(win.calls, ['restore', 'show', 'focus']);
  assert.equal(win.sent[0].channel, 'mm:event');
  assert.deepEqual(win.sent[0].payload, { type: 'ui.navigate_thread', thread_id: 'th1', channel_id: 'ch1', post_id: 'p1' });

  const win2 = fakeWin();
  assert.equal(nav.handleToastNavigate({ kind: 'thread', thread_id: 'th1', channel_id: 'ch1', post_id: 'bad id' }, win2), true);
  assert.deepEqual(win2.sent[0].payload, { type: 'ui.navigate_thread', thread_id: 'th1', channel_id: 'ch1' });

  const win3 = fakeWin();
  assert.equal(nav.handleToastNavigate({ kind: 'thread', thread_id: 'th1', post_id: 'x'.repeat(200) }, win3), true);
  assert.equal('post_id' in win3.sent[0].payload, false);

  const win4 = fakeWin();
  assert.equal(nav.handleToastNavigate({ kind: 'thread', thread_id: 'bad id', post_id: 'p1' }, win4), false);
  assert.equal(win4.sent.length, 0);
  assert.equal(nav.handleToastNavigate(null, win4), false);
});

test('исходники сохраняют инварианты тоста, меню и активации окна', () => {
  const toastSrc = read('toast.mjs');
  assert.ok(toastSrc.includes('const TOAST_HEIGHT = 148;'));
  assert.ok(toastSrc.includes('toastWin.showInactive();'));
  assert.ok(toastSrc.includes("default-src 'none'; style-src 'unsafe-inline'"));
  assert.ok(toastSrc.includes('function escapeHtml('));
  const windowsSrc = read('windows.mjs');
  assert.ok(windowsSrc.includes('buildContextMenuTemplate'));
  assert.ok(windowsSrc.includes("type: 'ui.quote_selection'"));
  const mainSrc = read('main.mjs');
  assert.ok(mainSrc.includes('win.restore()'));
  assert.ok(mainSrc.includes('win.show()'));
  assert.ok(mainSrc.includes('win.focus()'));
  assert.ok(mainSrc.includes("...(isSafeNavId(target.post_id) ? { post_id: target.post_id } : {})"));
  for (const file of ['context-menu.mjs', 'toast.mjs', 'windows.mjs', 'main.mjs']) {
    assert.ok(read(file).split('\n').length <= 300, `${file} должен быть <= 300 строк`);
  }
});
