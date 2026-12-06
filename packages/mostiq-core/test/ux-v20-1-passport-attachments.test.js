import test from 'node:test';
import assert from 'node:assert/strict';
import { seededDb } from './helpers.js';
import { buildAutoPassport } from '../src/passport-auto.js';
import { threadView } from '../src/inbox.js';
import { threadIdentityFields } from '../src/thread-identity.js';

const attachment = {
  title: '[FIRING] **API latency**', pretext: 'Production monitoring',
  fallback: '[FIRING] API latency', text: 'Error: p95 latency exceeds 2 seconds',
  title_link: 'https://grafana.example.org/alert/12',
  actions: [{ url: 'https://docs.example.org/runbook/api' }],
};

test('UX-v20.1: пустой message Grafana даёт три содержательных поля из attachments', () => {
  const rootPost = { id: 'root', message: '', props_json: JSON.stringify({ attachments: [attachment] }) };
  const passport = buildAutoPassport(null, { id: 'root', title: 'Тред без темы' }, { type: 'O' }, [], { rootPost });
  assert.equal(passport.title, '[FIRING] API latency');
  assert.equal(passport.overview, '[FIRING] API latency');
  assert.equal(passport.gist, attachment.text);
  assert.equal(passport.next_step, 'Проверить runbook: docs.example.org');
  assert.ok(passport.root_text.includes(attachment.text));
  assert.ok(!passport.root_text.includes('https://'));
  assert.notEqual(passport.gist, passport.overview);
});

test('UX-v20.1: 150 символов корня сохраняются в title, списке и root_text; ручное имя защищено', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const message = 'Важное описание неисправности '.repeat(5).padEnd(150, '!').slice(0, 150);
  ctx.db.prepare('UPDATE posts SET message = ? WHERE id = ?').run(message, 'p1');
  const view = threadView(ctx.db, 'p1');
  assert.equal(view.passport.title, message.trim());
  assert.equal(view.thread.root_text, message.trim());
  assert.equal(view.passport.root_text, message.trim());
  const first = ctx.db.prepare('SELECT * FROM posts WHERE id = ?').get('p1');
  const identity = threadIdentityFields(ctx.db, { t: { id: 'p1', channel_id: 'c_dev', title: 'Старый короткий заголовок' }, first });
  assert.equal(identity.title, message.trim());
  const locked = buildAutoPassport(null, {}, { type: 'O' }, [first], { existing: { title: 'Моё имя', title_locked: 1 } });
  assert.equal(locked.title, 'Моё имя');
  assert.equal(locked.root_text, message.trim());
});

test('UX-v20.1: частичная страница без корня всё равно строит паспорт из настоящего корня', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  ctx.db.prepare('UPDATE posts SET message = ?, props_json = ?, type = ? WHERE id = ?')
    .run('', JSON.stringify({ attachments: [attachment] }), 'slack_attachment', 'p1');
  const afterSeq = ctx.db.prepare('SELECT seq FROM posts WHERE id = ?').get('p2').seq;
  const view = threadView(ctx.db, 'p1', { afterSeq, limit: 1 });
  assert.equal(view.partial_window, true);
  assert.ok(view.items.every((item) => item.post?.id !== 'p1'));
  assert.equal(view.passport.title, '[FIRING] API latency');
  assert.equal(view.passport.overview, '[FIRING] API latency');
  assert.ok(view.thread.root_text.includes(attachment.text));
});

test('UX-v20.1: без отдельной проблемы и действия нет выдуманных полей', () => {
  const passport = buildAutoPassport(null, {}, { type: 'O' }, [{ message: 'Релиз готов' }]);
  assert.equal(passport.overview, 'Релиз готов');
  assert.equal(passport.gist, '');
  assert.equal(passport.next_step, '');
  const answered = buildAutoPassport(null, {}, { type: 'O' }, [{ message: 'Готово', user_id: 'me' }]);
  assert.equal(answered.next_step, 'Вы уже ответили — ждём собеседника');
});

test('UX-v20.1: закреплённый пользовательский title приоритетнее непустого корня', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const first = ctx.db.prepare('SELECT * FROM posts WHERE id = ?').get('p1');
  assert.ok(first.message.trim());
  const identity = threadIdentityFields(ctx.db, {
    t: { id: 'p1', channel_id: 'c_dev' }, first,
    passport: { title: 'Моё название', title_locked: 1, title_source: 'user' },
  });
  assert.equal(identity.title, 'Моё название');
});
