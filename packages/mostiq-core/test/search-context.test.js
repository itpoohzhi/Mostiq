// Проверки контекста, безопасных подписей и пакетной загрузки.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { buildContextSnippet, buildMultiContextSnippet, enrichSearchGroups } from '../src/search-context.js';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, first_name TEXT, last_name TEXT, nickname TEXT, is_bot INTEGER);
    CREATE TABLE channels (id TEXT PRIMARY KEY, name TEXT, display_name TEXT, type TEXT, peer_user_id TEXT);
    CREATE TABLE threads (id TEXT PRIMARY KEY, reply_count INTEGER);
    INSERT INTO users VALUES ('u', 'alice', 'Алиса', 'Иванова', '', 0);
    INSERT INTO channels VALUES ('public', 'general', 'Общий', 'O', NULL);
    INSERT INTO channels VALUES ('dm', 'me__u', '', 'D', 'u');
    INSERT INTO threads VALUES ('t', 7);
  `);
  return db;
}

function group(channelId = 'public', userId = 'u', threadId = 't') {
  return {
    thread_id: threadId, channel_id: channelId, title: '',
    matches: [{ post_id: threadId, user_id: userId }],
  };
}

test('контекст сохраняет регистр и выделяет все вхождения', () => {
  const result = buildContextSnippet('До\nПоИсК\tи ПОИСК после', 'поиск');
  assert.equal(result.context, 'До ПоИсК и ПОИСК после');
  assert.deepEqual(result.context_ranges, [[3, 8], [11, 16]]);
  assert.deepEqual(buildContextSnippet('', 'x'), { context: '', context_ranges: [] });
});

test('слова используются при отсутствии фразы, диапазоны не пересекаются', () => {
  const result = buildContextSnippet('Кот и собака, кот', 'кот собака');
  assert.deepEqual(result.context_ranges, [[0, 3], [6, 12], [14, 17]]);
  assert.deepEqual(buildContextSnippet('İ поиск', 'поиск').context_ranges, []);
});

test('в длинном сообщении окно строится вокруг отдельных слов без цельной фразы', () => {
  const result = buildContextSnippet(`${'x'.repeat(250)} кот и собака`, 'кот собака');
  assert.ok(result.context.includes('кот'));
  assert.ok(result.context.includes('собака'));
  assert.ok(result.context.startsWith('…'));
  assert.equal(result.context_ranges.length, 2);
  assert.deepEqual(result.context_ranges.map((range) => result.context.slice(...range)), ['кот', 'собака']);
});

test('окно обрезается с многоточиями без разрыва суррогатных пар (UX-v19: -110/+210)', () => {
  // Эмодзи занимает индексы 109–110; левая граница окна (anchor − 110 = 110) попадает в середину пары.
  const result = buildContextSnippet(`${'a'.repeat(109)}😀${'b'.repeat(109)}TARGET${'c'.repeat(300)}`, 'target');
  assert.ok(result.context.startsWith('…😀'));
  assert.ok(result.context.endsWith('…'));
  assert.equal(result.context.slice(...result.context_ranges[0]), 'TARGET');
});

test('UX-v19: окно ≈ 320 символов вокруг якоря (≈ +1 строка текста)', () => {
  const result = buildContextSnippet(`${'a'.repeat(400)}TARGET${'c'.repeat(400)}`, 'target');
  // 110 слева + 6 якорь + 210 справа + два многоточия.
  assert.equal(result.context.length, 110 + 6 + 210 + 2);
  assert.ok(result.context.length > 300 && result.context.length <= 330);
  const short = buildContextSnippet(`${'a'.repeat(100)}TARGET${'c'.repeat(200)}`, 'target');
  assert.equal(short.context.startsWith('…'), false, 'до границы 110 слева многоточия нет');
  assert.equal(short.context.endsWith('…'), false, 'до границы 210 справа многоточия нет');
});

test('UX-v19: мультитермный сниппет подсвечивает q и LLM-запросы, окно — у первого найденного', () => {
  const text = `Релиз прошёл. ${'x'.repeat(300)} Деплой на прод завтра`;
  const result = buildMultiContextSnippet(text, ['выкладка', 'деплой', 'прод']);
  assert.ok(result.context.includes('Деплой'));
  assert.deepEqual(result.context_ranges.map((r) => result.context.slice(...r).toLowerCase()), ['деплой', 'прод']);
  assert.deepEqual(buildMultiContextSnippet('', ['x']), { context: '', context_ranges: [] });
  assert.deepEqual(buildMultiContextSnippet('Текст', []).context_ranges, []);
});

test('пользователь, публичный канал и известное число ответов', () => {
  const db = fixture();
  try {
    const groups = [group()];
    enrichSearchGroups(db, groups, new Map([['t', { message: 'Текст поиска' }]]), 'поиска');
    const g = groups[0], match = g.matches[0];
    assert.equal(g.channel_name, 'general');
    assert.equal(g.channel_display_name, 'Общий');
    assert.equal(g.channel_type, 'O');
    assert.equal(g.is_dm, false);
    assert.equal(g.reply_count, 7);
    assert.equal(g.matches_count, 1);
    assert.ok(match.author.includes('Алиса'));
    assert.equal(match.author_username, 'alice');
    assert.equal(match.hydrate_state, 'resolved');
    assert.equal(match.context, 'Текст поиска');
  } finally {
    db.close();
  }
});

test('DM получает имя собеседника и безопасный заголовок', () => {
  const db = fixture();
  try {
    const groups = [group('dm', 'u', 'missing')];
    groups[0].title = 'me__u';
    enrichSearchGroups(db, groups, new Map(), 'x');
    assert.equal(groups[0].is_dm, true);
    assert.ok(groups[0].peer_name.includes('Алиса'));
    assert.equal(groups[0].channel_display_name, groups[0].peer_name);
    assert.equal(groups[0].title, groups[0].peer_name);
    assert.equal(groups[0].reply_count, null);
  } finally {
    db.close();
  }
});

test('вебхук и вложение имеют приоритет над владельцем', () => {
  const db = fixture();
  try {
    for (const props of [
      { from_webhook: true, override_username: 'Оповещения', override_icon_url: 'https://example.org/icon.png' },
      { attachments: [{ author_name: 'Мониторинг', text: 'Сбой' }] },
    ]) {
      const groups = [group()];
      enrichSearchGroups(db, groups, new Map([['t', { props_json: JSON.stringify(props) }]]), 'x');
      const match = groups[0].matches[0];
      assert.equal(match.author, props.override_username || 'Мониторинг');
      assert.equal(match.is_bot, true);
      assert.equal(match.hydrate_state, 'webhook');
      assert.equal(match.override_icon_url, props.override_icon_url || null);
    }
  } finally {
    db.close();
  }
});

test('отсутствующий пользователь не раскрывает технический идентификатор', () => {
  const db = fixture();
  try {
    const id = 'a'.repeat(26), groups = [group('public', id)];
    enrichSearchGroups(db, groups, new Map(), 'x');
    assert.equal(groups[0].matches[0].author, '');
    assert.equal(groups[0].matches[0].hydrate_state, 'unresolved');
  } finally {
    db.close();
  }
});

test('минимальная схема и пустые справочники безопасны', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const schema of [
      '',
      'CREATE TABLE channels (id TEXT); CREATE TABLE users (id TEXT); CREATE TABLE threads (id TEXT);',
    ]) {
      if (schema) db.exec(schema);
      const groups = [group()];
      enrichSearchGroups(db, groups, new Map(), 'x');
      assert.equal(groups[0].channel_display_name, null);
      assert.equal(groups[0].reply_count, null);
      assert.equal(groups[0].matches[0].author, '');
    }
  } finally {
    db.close();
  }
});

function batchCount(size) {
  const db = fixture();
  let count = 0;
  const wrapped = {
    prepare(sql) {
      if (/\bIN\s*\(/i.test(sql)) count++;
      return db.prepare(sql);
    },
  };
  try {
    const insertChannel = db.prepare('INSERT INTO channels VALUES (?, ?, ?, ?, ?)');
    const insertThread = db.prepare('INSERT INTO threads VALUES (?, ?)');
    const groups = Array.from({ length: size }, (_, i) => {
      insertChannel.run(`c${i}`, 'me__u', '', 'D', 'u');
      insertThread.run(`t${i}`, i);
      return group(`c${i}`, 'u', `t${i}`);
    });
    enrichSearchGroups(wrapped, groups, new Map(), 'x');
    return count;
  } finally {
    db.close();
  }
}

test('число пакетных IN-запросов одинаково для 10 и 50 групп', () => {
  assert.equal(batchCount(10), 3);
  assert.equal(batchCount(50), 3);
});
