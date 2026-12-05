import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { extractReplyTargetId, resolvePostRootId, buildReplyMetaIndex, replyExcerpt } from '../src/reply-meta.js';

const usersById = new Map([
  ['u_anna', { id: 'u_anna', username: 'anna', first_name: 'Анна', last_name: 'Иванова' }],
  ['u_boris', { id: 'u_boris', username: 'boris', nickname: 'Борис' }],
]);

function post(id, message, extra = {}) {
  return { id, message, user_id: 'u_anna', thread_id: id, ...extra };
}

test('extractReplyTargetId: только строковый props.reply_to_post_id, иначе пусто', () => {
  assert.equal(extractReplyTargetId({ props: { reply_to_post_id: 'p_root' } }), 'p_root');
  assert.equal(extractReplyTargetId({ props_json: '{"reply_to_post_id":"p_root"}' }), 'p_root');
  assert.equal(extractReplyTargetId({ props: { reply_to_post_id: 42 } }), '');
  assert.equal(extractReplyTargetId({ props: {} }), '');
  assert.equal(extractReplyTargetId({}), '');
  assert.equal(extractReplyTargetId(null), '');
});

test('resolvePostRootId: props.root_id приоритетнее thread_id; thread_id === id даёт пусто', () => {
  assert.equal(resolvePostRootId({ id: 'p2', props: { root_id: 'p1' }, thread_id: 'p9' }), 'p1');
  assert.equal(resolvePostRootId({ id: 'p2', thread_id: 'p1' }), 'p1');
  assert.equal(resolvePostRootId({ id: 'p1', thread_id: 'p1' }), '');
  assert.equal(resolvePostRootId({ id: 'p1' }), '');
  assert.equal(resolvePostRootId(null), '');
});

test('обрезка цитаты до 160 символов (ровно 160, без переполнения)', () => {
  const long = 'я'.repeat(500);
  const rows = [
    post('p_root', long),
    post('p_reply', 'ответ', { props: { reply_to_post_id: 'p_root' } }),
  ];
  const meta = buildReplyMetaIndex(rows, { usersById }).get('p_reply');
  assert.equal(meta.reply_to_excerpt.length, 160);
  assert.equal(meta.reply_to_excerpt, 'я'.repeat(160));
  assert.equal(meta.reply_to_missing, false);
  assert.equal(meta.reply_to_author, 'Анна Иванова');
  assert.equal(meta.reply_to_post_id, 'p_root');
});

test('кастомный maxExcerpt respected, дефолт 160', () => {
  assert.equal(replyExcerpt('x'.repeat(50), 10).length, 10);
  assert.equal(replyExcerpt('x'.repeat(500)).length, 160);
  assert.equal(replyExcerpt('короткий текст'), 'короткий текст');
});

test('переводы строк и табы схлопываются в одиночные пробелы, plain-text одной строкой', () => {
  const rows = [
    post('p_root', 'первая строка\nвторая\r\nтретья\t\tконец'),
    post('p_reply', 'ок', { props: { reply_to_post_id: 'p_root' } }),
  ];
  const meta = buildReplyMetaIndex(rows, { usersById }).get('p_reply');
  assert.equal(meta.reply_to_excerpt, 'первая строка вторая третья конец');
  assert.ok(!/[\r\n\t]/.test(meta.reply_to_excerpt));
});

test('markdown-разметка цитаты убирается: код, ссылки, цитирование, emphasis', () => {
  const rows = [
    post('p_root', '> **важно**: см [док](https://example.com) и `код`\n```\nблок\n```'),
    post('p_reply', 'ок', { props: { reply_to_post_id: 'p_root' } }),
  ];
  const meta = buildReplyMetaIndex(rows, { usersById }).get('p_reply');
  assert.equal(meta.reply_to_excerpt, 'важно: см док и код блок');
});

test('reply_to_missing: true, если родительского поста нет в окне; пустые author/excerpt', () => {
  const rows = [post('p_reply', 'ответ', { props: { reply_to_post_id: 'p_far_away' } })];
  const meta = buildReplyMetaIndex(rows, { usersById }).get('p_reply');
  assert.deepEqual(meta, {
    reply_to_post_id: 'p_far_away',
    reply_to_missing: true,
    reply_to_author: '',
    reply_to_excerpt: '',
  });
});

test('индекс содержит только посты с валидным reply-target; строки без id игнорируются', () => {
  const rows = [
    post('p_root', 'корень'),
    post('p_plain', 'без цитаты'),
    post('p_bad', 'числовой target', { props: { reply_to_post_id: 7 } }),
    post('p_reply', 'ответ', { props_json: '{"reply_to_post_id":"p_root"}' }),
    { message: 'строка без id', props: { reply_to_post_id: 'p_root' } },
    null,
  ];
  const index = buildReplyMetaIndex(rows, { usersById });
  assert.ok(index instanceof Map);
  assert.deepEqual([...index.keys()], ['p_reply']);
  assert.equal(index.get('p_reply').reply_to_excerpt, 'корень');
});

test('автор берётся из usersById (Map и plain-object), fallback на author-поле строки', () => {
  const rows = [
    post('p_root', 'текст', { user_id: 'u_boris' }),
    post('p_reply', 'ок', { props: { reply_to_post_id: 'p_root' } }),
    post('p_root2', 'текст2', { user_id: 'u_ghost', author: 'Гость' }),
    post('p_reply2', 'ок', { props: { reply_to_post_id: 'p_root2' } }),
  ];
  const fromMap = buildReplyMetaIndex(rows, { usersById });
  assert.equal(fromMap.get('p_reply').reply_to_author, 'Борис');
  assert.equal(fromMap.get('p_reply2').reply_to_author, 'Гость');
  const fromObj = buildReplyMetaIndex(rows, { usersById: { u_boris: { username: 'boris' } } });
  assert.equal(fromObj.get('p_reply').reply_to_author, 'boris');
  const noUsers = buildReplyMetaIndex(rows);
  assert.equal(noUsers.get('p_reply').reply_to_author, '');
});

test('0 внешних вызовов: fetch/http/https не трогаются при построении индекса', (t) => {
  const originals = {
    fetch: globalThis.fetch,
    httpRequest: http.request, httpGet: http.get,
    httpsRequest: https.request, httpsGet: https.get,
  };
  let calls = 0;
  const trap = (...args) => { calls += 1; throw new Error('network call forbidden'); };
  globalThis.fetch = trap;
  http.request = trap; http.get = trap;
  https.request = trap; https.get = trap;
  t.after(() => {
    globalThis.fetch = originals.fetch;
    http.request = originals.httpRequest; http.get = originals.httpGet;
    https.request = originals.httpsRequest; https.get = originals.httpsGet;
  });
  const rows = [
    post('p_root', 'корень'),
    post('p_reply', 'ответ', { props: { reply_to_post_id: 'p_root' } }),
    post('p_lost', 'ответ', { props: { reply_to_post_id: 'p_missing' } }),
  ];
  const index = buildReplyMetaIndex(rows, { usersById });
  assert.equal(index.size, 2);
  assert.equal(calls, 0);
});

test('чистота: входные rows и props не мутируются, повторный вызов идемпотентен', () => {
  const rows = [
    post('p_root', '  корень\nс переносом  '),
    post('p_reply', 'ответ', { props: { reply_to_post_id: 'p_root' } }),
  ];
  const snapshot = JSON.stringify(rows);
  const first = buildReplyMetaIndex(rows, { usersById });
  const second = buildReplyMetaIndex(rows, { usersById });
  assert.equal(JSON.stringify(rows), snapshot);
  assert.deepEqual([...first.entries()], [...second.entries()]);
  assert.equal(first.get('p_reply').reply_to_excerpt, 'корень с переносом');
});

import { extractWebhookMeta, sanitizeAttachments } from '../src/reply-meta.js';

test('C-04: extractWebhookMeta нормализует from_webhook, override_username<=64 и строго https: для иконок', () => {
  const longName = `  ${'Б'.repeat(80)}  `;
  const row = post('p_wh', 'alert', {
    props: {
      from_webhook: 'true',
      override_username: longName,
      override_icon_url: 'http://insecure.example/icon.png',
    },
  });
  const meta = extractWebhookMeta(row);
  assert.equal(meta.from_webhook, true);
  assert.equal(meta.is_bot, true);
  assert.equal(Array.from(meta.override_username).length, 64);
  assert.equal(meta.override_icon_url, null);

  const httpsRow = post('p_wh2', 'alert', {
    props: { from_webhook: true, override_icon_url: 'https://cdn.example/bot.png' },
  });
  assert.equal(extractWebhookMeta(httpsRow).override_icon_url, 'https://cdn.example/bot.png');
});

test('C-04: sanitizeAttachments фильтрует цвета и опасные схемы URL', () => {
  const attachments = sanitizeAttachments({
    attachments: [
      {
        color: '#22c55e',
        title: 'Build',
        title_link: 'https://ci.example/1',
        author_link: 'javascript:alert(1)',
        author_icon: 'http://ci.example/a.png',
        image_url: 'https://ci.example/img.png',
        thumb_url: 'data:image/png;base64,AAA',
        footer_icon: 'https://ci.example/f.png',
        fields: [{ title: 'Env', value: 'prod', short: 1 }],
      },
      { color: 'red;position:fixed', title_link: 'http://ok.example/x' },
    ],
  });
  assert.equal(attachments.length, 2);
  assert.equal(attachments[0].color, '#22c55e');
  assert.equal(attachments[0].title_link, 'https://ci.example/1');
  assert.equal(attachments[0].author_link, null);
  assert.equal(attachments[0].author_icon, null);
  assert.equal(attachments[0].image_url, 'https://ci.example/img.png');
  assert.equal(attachments[0].thumb_url, null);
  assert.equal(attachments[0].footer_icon, 'https://ci.example/f.png');
  assert.deepEqual(attachments[0].fields, [{ title: 'Env', value: 'prod', short: true }]);
  assert.equal(attachments[1].color, null);
  assert.equal(attachments[1].title_link, 'http://ok.example/x');
});
