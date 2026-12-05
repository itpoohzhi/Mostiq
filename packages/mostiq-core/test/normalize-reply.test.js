// C2.5: normalizePost — root_id/thread_id, whitelist props (без permalink/URL), file_ids только строки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePost } from '../src/normalize.js';

function rawPost(extra = {}) {
  return { id: 'p_reply', channel_id: 'c1', user_id: 'u1', create_at: 10, message: 'ответ', ...extra };
}

test('root_id сохраняется аддитивно, thread_id = root_id для ответа в треде', () => {
  const p = normalizePost(rawPost({ root_id: 'p_root' }));
  assert.equal(p.root_id, 'p_root');
  assert.equal(p.thread_id, 'p_root');
  assert.equal(p.id, 'p_reply');
});

test('корневой пост без root_id: root_id пустой, thread_id === id', () => {
  const p = normalizePost(rawPost());
  assert.equal(p.root_id, '');
  assert.equal(p.thread_id, 'p_reply');
});

test('алиасы rootId/threadId/thread_id дают тот же root_id и thread_id', () => {
  for (const key of ['rootId', 'thread_id', 'threadId']) {
    const p = normalizePost(rawPost({ [key]: 'p_root' }));
    assert.equal(p.root_id, 'p_root', key);
    assert.equal(p.thread_id, 'p_root', key);
  }
});

test('props.permalink отбрасывается на уровне нормализации props_json', () => {
  const p = normalizePost(rawPost({
    root_id: 'p_root',
    props: { permalink: 'https://evil.example', reply_to_post_id: 'p_root' },
  }));
  const props = JSON.parse(p.props_json);
  assert.equal(props.permalink, undefined);
  assert.ok(!p.props_json.includes('evil.example'));
  assert.equal(props.reply_to_post_id, 'p_root');
  assert.equal(props.root_id, 'p_root');
});

test('произвольные URL-ключи props не копируются (url/link/image_url/redirect)', () => {
  const p = normalizePost(rawPost({
    props: {
      url: 'https://evil.example/a',
      link: 'https://evil.example/b',
      image_url: 'https://evil.example/c',
      redirect: 'https://evil.example/d',
      from_webhook: 'true',
      reply_to_post_id: 'p_root',
    },
  }));
  const props = JSON.parse(p.props_json);
  assert.deepEqual(Object.keys(props).sort(), ['from_webhook', 'reply_to_post_id']);
  assert.ok(!p.props_json.includes('evil.example'));
});

test('reply_to_post_id сохраняется только как непустая строка', () => {
  const keep = normalizePost(rawPost({ props: { reply_to_post_id: 'p_root' } }));
  assert.equal(JSON.parse(keep.props_json).reply_to_post_id, 'p_root');
  for (const bad of ['', 42, null, { id: 'x' }]) {
    const p = normalizePost(rawPost({ props: { reply_to_post_id: bad } }));
    assert.equal(JSON.parse(p.props_json).reply_to_post_id, undefined, JSON.stringify(bad));
  }
});

test('props.root_id в props_json берётся из нормализованного rootId, не из мусора', () => {
  const p = normalizePost(rawPost({ root_id: 'p_root', props: { root_id: 42 } }));
  assert.equal(JSON.parse(p.props_json).root_id, 'p_root');
  const noRoot = normalizePost(rawPost({ props: { root_id: 'p_ghost' } }));
  assert.equal(noRoot.root_id, '');
  assert.equal(JSON.parse(noRoot.props_json).root_id, undefined);
});

test('attachments сохраняются только если это массив', () => {
  const att = [{ id: 'a1', pretext: 'цитата' }];
  const p = normalizePost(rawPost({ props: { attachments: att } }));
  assert.deepEqual(JSON.parse(p.props_json).attachments, att);
  const bad = normalizePost(rawPost({ props: { attachments: 'https://evil.example' } }));
  assert.equal(JSON.parse(bad.props_json).attachments, undefined);
});

test('file_ids_json: массив непустых строковых ID, мусор отфильтрован', () => {
  const p = normalizePost(rawPost({ file_ids: ['f1', '', 42, null, 'f2', {}] }));
  assert.deepEqual(JSON.parse(p.file_ids_json), ['f1', 'f2']);
});

test('file_ids_json: не-массив или отсутствие даёт []', () => {
  for (const raw of [rawPost(), rawPost({ file_ids: 'f1' }), rawPost({ file_ids: null })]) {
    assert.deepEqual(JSON.parse(normalizePost(raw).file_ids_json), []);
  }
});

test('props отсутствует/не объект — props_json безопасен, permalink не появляется', () => {
  for (const props of [undefined, null, 'https://evil.example', ['permalink']]) {
    const p = normalizePost(rawPost({ props }));
    const parsed = JSON.parse(p.props_json);
    assert.equal(typeof parsed, 'object');
    assert.equal(parsed.permalink, undefined);
    assert.ok(!p.props_json.includes('evil.example'));
  }
});

test('normalizePost без id возвращает null (контракт не сломан)', () => {
  assert.equal(normalizePost({}), null);
  assert.equal(normalizePost(null), null);
});

test('интеграция с reply-meta: whitelist-props дают корректный root и reply target', async () => {
  const { resolvePostRootId, extractReplyTargetId } = await import('../src/reply-meta.js');
  const p = normalizePost(rawPost({
    root_id: 'p_root',
    props: { reply_to_post_id: 'p_root', permalink: 'https://evil.example' },
    file_ids: ['f1'],
  }));
  assert.equal(resolvePostRootId(p), 'p_root');
  assert.equal(extractReplyTargetId(p), 'p_root');
});
