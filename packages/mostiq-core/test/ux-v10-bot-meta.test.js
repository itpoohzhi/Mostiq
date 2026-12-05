// W0-07 (REQ-05, REQ-06): красные регрессии extractWebhookMeta — определение бот-поста и имени бота (AD-004).
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractWebhookMeta } from '../src/reply-meta.js';

const OWNER = 'Виталий Копачев';

function row(over = {}) {
  return { id: 'p1', user_id: 'owner-uid', author_name: OWNER, author: OWNER, username: 'vkopachev', message: '', type: '', props_json: '{}', ...over };
}

test('seq 16035-like: slack_attachment с footer «Grafana v13.1.0» → бот «Grafana», вложение непустое', () => {
  const props = { attachments: [{ color: 'danger', title: '[FIRING] Alert', text: 'cpu high', footer: 'Grafana v13.1.0' }] };
  const meta = extractWebhookMeta(row({ type: 'slack_attachment', props_json: JSON.stringify(props) }));
  assert.equal(meta.is_bot, true);
  assert.equal(meta.override_username, 'Grafana');
  assert.equal(meta.is_empty_attachment, false);
  assert.equal(meta.attachments.length, 1);
  assert.notEqual(meta.override_username, OWNER);
});

test('пустой slack_attachment без props → бот «Бот» и is_empty_attachment', () => {
  const meta = extractWebhookMeta(row({ type: 'slack_attachment', props_json: '{}' }));
  assert.equal(meta.is_bot, true);
  assert.equal(meta.override_username, 'Бот');
  assert.equal(meta.is_empty_attachment, true);
  assert.notEqual(meta.override_username, 'Webhook Bot');
  assert.notEqual(meta.override_username, OWNER);
});

test('props.from_bot (строка и булево) считается сигналом бота; имя не из users', () => {
  for (const flag of ['true', true]) {
    const meta = extractWebhookMeta(row({ message: 'метрики за час', props_json: JSON.stringify({ from_bot: flag }) }));
    assert.equal(meta.is_bot, true, `from_bot=${String(flag)}`);
    assert.notEqual(meta.override_username, OWNER);
    assert.notEqual(meta.override_username, 'vkopachev');
  }
});

test('текстовый пост человека с вложением и непустым message → не бот', () => {
  const props = { attachments: [{ title: 'Скриншот', text: 'см. вложение', footer: 'Grafana v13.1.0' }] };
  const meta = extractWebhookMeta(row({ message: 'Коллеги, глянь график', props_json: JSON.stringify(props) }));
  assert.equal(meta.is_bot, false);
  assert.ok(!meta.is_empty_attachment);
  assert.equal(meta.override_username, null);
});

test('seq 17400-like: props {} и обычный пост → не бот, без имени и без is_empty_attachment', () => {
  for (const message of ['', 'обычный текст']) {
    const meta = extractWebhookMeta(row({ message, props_json: '{}' }));
    assert.equal(meta.is_bot, false, `message=${JSON.stringify(message)}`);
    assert.equal(meta.override_username, null);
    assert.ok(!meta.is_empty_attachment);
  }
});
