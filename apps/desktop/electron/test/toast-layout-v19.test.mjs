import test from 'node:test';
import assert from 'node:assert/strict';
import { computeToastHeight, computeToastLayout, hitTestToastTarget, TOAST_WIDTH } from '../toast-layout.mjs';
import { renderToastHtml, resolveToastRenderLayout, TOAST_BASE_CSS } from '../toast-html.mjs';

test('v19: двухстрочный заголовок, независимые строки контекста и высота по наличию метаданных', () => {
  assert.equal(TOAST_WIDTH, 380);
  for (const [fs, height] of [[12, 173], [15, 191], [22, 237]]) {
    assert.equal(computeToastHeight(fs, { hasChannel: true }), height);
    assert.equal(computeToastHeight(fs, { hasChannel: true, hasThread: true }), height + 23);
    assert.equal(computeToastHeight(fs, { hasChannel: true, hasThread: true, hasAttachments: true }), height + 41);
    assert.equal(computeToastHeight(fs, { hasChannel: false }), height - 26);
  }
  assert.match(TOAST_BASE_CSS, /\.title \{[^}]*-webkit-line-clamp: 2[^}]*white-space: normal/);
  assert.match(TOAST_BASE_CSS, /\.toast-nav \{[^}]*flex-direction: column/);
  assert.doesNotMatch(TOAST_BASE_CSS, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test('v19: вся ширина канала кликабельна; строка треда не пересекается с hit-test канала', () => {
  for (const fs of [12, 15, 22]) {
    const layout = computeToastLayout({ fontSize: fs, hasChannel: true, hasThread: true });
    const rect = layout.channelRect;
    assert.equal(rect.width, 326);
    assert.equal(rect.y, 34 + layout.headerHeight);
    for (const x of [rect.x + 1, rect.x + rect.width - 1]) {
      assert.equal(hitTestToastTarget({ x, y: rect.y + 1 }, layout), 'channel');
      assert.equal(hitTestToastTarget({ x, y: rect.y + rect.height + 4 }, layout), 'thread');
    }
    assert.equal(hitTestToastTarget({ x: layout.closeRect.x + 1, y: layout.closeRect.y + 1 }, layout), 'close');
  }
  assert.equal(computeToastLayout().channelRect, null);
});

test('v19: HTML использует тот же layout, отдельное действие канала и экранирование', () => {
  const raw = { author_name: 'Длинное имя '.repeat(12), channel_name: '<script>канал', thread_title: '**Тред** <script>', body: 'Текст', attachment_count: 2 };
  const layout = resolveToastRenderLayout(raw, { fontSize: 22 });
  const html = renderToastHtml(raw, '', { fontSize: 22 });
  assert.match(html, new RegExp(`--toast-header-h:${layout.headerHeight}px`));
  assert.match(html, /class="toast-channel-row" data-action="open-channel"/);
  assert.match(html, /class="toast-thread-row"[^>]*><strong>Тред<\/strong>/);
  assert.equal((html.match(/data-action=/g) ?? []).length, 1);
  assert.doesNotMatch(html, /class="toast-(channel|thread)-pill"|<script>/);
  assert.doesNotMatch(renderToastHtml({ body: 'Просто сообщение' }), /class="toast-thread-row"/);
});
