// UX-v19 REQ-07: юнит-тесты стадий плана/выбора (парсинг, anti-hallucination, лимиты токенов).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlan, normalizeQueries, planQueries, MAX_PLAN_QUERIES } from '../src/search-llm-plan.js';
import { parseSelection, applySelection, selectCandidates, MAX_SELECTED, MAX_REASON_CHARS } from '../src/search-llm-select.js';
import { buildCandidateLines, MAX_CANDIDATES } from '../src/search-llm-candidates.js';

const budget = () => ({ remainingMs: () => 5000, signal: new AbortController().signal });
const stubClient = (content) => {
  const calls = [];
  return { calls, chat: async (req) => { calls.push(req); return { content, model: 'stub' }; } };
};

test('parsePlan: fences, лишний текст, голый массив; мусор → пустой неструктурный план', () => {
  assert.deepEqual(parsePlan('```json\n{"queries":["deploy","выкатка"]}\n```', 'деплой'), { queries: ['deploy', 'выкатка'], structured: true });
  assert.deepEqual(parsePlan('Вот: {"queries":["a1","b2"]} ок', 'q').queries, ['a1', 'b2']);
  assert.deepEqual(parsePlan('["релиз","release"]', 'q').queries, ['релиз', 'release']);
  assert.deepEqual(parsePlan('Просто текст без JSON', 'q'), { queries: [], structured: false });
  assert.deepEqual(parsePlan('{"answer":"legacy"}', 'q'), { queries: [], structured: false });
  assert.deepEqual(parsePlan(undefined, 'q'), { queries: [], structured: false });
});

test('normalizeQueries: дубли, исходный запрос, короткие/длинные, максимум 5', () => {
  const list = normalizeQueries(['Деплой', 'деплой', 'a', 'x'.repeat(81), 'release', 'RELEASE', 7, null, 'q1', 'q2', 'q3', 'q4', 'q5'], 'деплой');
  assert.deepEqual(list, ['release', 'q1', 'q2', 'q3', 'q4']);
  assert.equal(list.length, MAX_PLAN_QUERIES);
  assert.ok(!list.map((s) => s.toLowerCase()).includes('деплой'));
  assert.equal(new Set(list.map((s) => s.toLowerCase())).size, list.length);
  assert.deepEqual(normalizeQueries('не массив', 'q'), []);
});

test('planQueries: maxTokens=260, структурный JSON, ошибки клиента пробрасываются', async () => {
  const client = stubClient('{"queries":["deploy"]}');
  const plan = await planQueries({ client, query: 'деплой', budget: budget(), reasoningEffort: 'off' });
  assert.deepEqual(plan, { queries: ['deploy'], structured: true, model: 'stub' });
  assert.equal(client.calls[0].maxTokens, 260);
  assert.equal(client.calls[0].reasoningEffort, 'off');
  await assert.rejects(planQueries({ client: { chat: async () => { throw new Error('boom'); } }, query: 'q', budget: budget() }), /boom/);
  const spent = { remainingMs: () => 0, signal: new AbortController().signal };
  await assert.rejects(planQueries({ client, query: 'q', budget: spent }), /SEARCH_BUDGET_EXHAUSTED/);
});

test('selectCandidates: maxTokens=1000, кандидаты в промпте', async () => {
  const client = stubClient('{"selected":[]}');
  await selectCandidates({ client, query: 'деплой', lines: ['[1] id=p1 …'], budget: budget() });
  assert.equal(client.calls[0].maxTokens, 1000);
  assert.match(client.calls[0].messages[1].content, /\[1\] id=p1/);
});

test('parseSelection: selection / assist / ошибка', () => {
  const sel = parseSelection('```json\n{"answer":"Итог","selected":[{"post_id":"p1","reason":"r"},"p2"]}\n```');
  assert.equal(sel.kind, 'selection');
  assert.equal(sel.answer, 'Итог');
  assert.deepEqual(sel.selected, [{ post_id: 'p1', reason: 'r' }, { post_id: 'p2' }]);
  assert.equal(parseSelection('{"answer":"A","selected":[]}').kind, 'selection');
  assert.equal(parseSelection('{"answer":"B","expanded_query":null}').kind, 'assist');
  const plain = parseSelection('Длинный простой ответ без JSON-структуры.');
  assert.equal(plain.kind, 'assist');
  assert.equal(plain.note, 'plain');
  assert.equal(parseSelection('ок').error.code, 'LLM_PARSE');
});

function fakeDb(rows = {}, count = 3) {
  return {
    prepare: (sql) => ({
      all: (...p) => (/FROM posts WHERE id IN/.test(sql) ? p.filter((id) => rows[id]).map((id) => ({ id, message: rows[id] })) : []),
      get: () => ({ n: count }),
    }),
  };
}
const cand = (id, thread = `t-${id}`) => ({
  id, term: 'q', found_by: ['q'],
  group: { thread_id: thread, channel_id: 'c', title: `T ${thread}`, channel_display_name: 'Канал', channel_type: 'O', is_dm: false },
  match: { post_id: id, user_id: 'u1', is_bot: false, override_icon_url: null, context: `ctx ${id}`, context_ranges: [] },
});

test('applySelection: только реальные кандидаты, порядок LLM, группировка по треду, дубли и лимиты', () => {
  const candidates = [cand('a', 'T1'), cand('b', 'T1'), cand('c', 'T2')];
  const db = fakeDb({ a: 'Привет деплой', b: 'release now', c: 'ещё' });
  const out = applySelection({
    db, candidates, query: 'деплой', queries: ['release'],
    selected: [{ post_id: 'c', reason: ' почему\n так ' }, { post_id: 'ghost' }, { post_id: 'a' }, { post_id: 'c' }, { post_id: 'b', reason: 'z'.repeat(500) }, null, {}],
  });
  assert.equal(out.droppedUnknownIds, 3, 'ghost, null и пустой объект — не из кандидатов');
  assert.equal(out.selectedCount, 3);
  assert.deepEqual(out.groups.map((g) => g.thread_id), ['T2', 'T1']);
  assert.deepEqual(out.groups[1].matches.map((m) => m.post_id), ['a', 'b']);
  assert.deepEqual(out.groups.flatMap((g) => g.matches.map((m) => m.llm_rank)), [1, 2, 3]);
  assert.equal(out.groups[0].matches[0].llm_reason, 'почему так');
  assert.equal(out.groups[1].matches[1].llm_reason.length, MAX_REASON_CHARS);
  assert.equal(out.groups[1].matches_count, 2);
  assert.equal(out.groups[1].total_posts_in_thread, 3);
  const m = out.groups[1].matches[1];
  assert.equal(m.match_kind, 'llm_selected');
  assert.equal(m.user_id, 'u1');
  assert.equal(m.context.slice(...m.context_ranges[0]), 'release', 'подсветка по LLM-запросу');
  const many = Array.from({ length: 40 }, (_, i) => cand(`m${i}`));
  const capped = applySelection({ db: fakeDb(), candidates: many, query: 'q', selected: many.map((c) => ({ post_id: c.id })) });
  assert.equal(capped.selectedCount, MAX_SELECTED);
  assert.equal(applySelection({ db, candidates, query: 'q', selected: 'нет' }).selectedCount, 0);
});

test('buildCandidateLines: id, редактирование секретов и граница «показанных» кандидатов', () => {
  const secret = { ...cand('s1'), match: { ...cand('s1').match, context: 'token=ABCSECRET123 см. тут' } };
  const { lines, shown } = buildCandidateLines([secret, cand('s2')]);
  assert.equal(lines.length, 2);
  assert.equal(shown.length, 2);
  assert.match(lines[0], /^\[1\] id=s1 /);
  assert.doesNotMatch(lines.join('\n'), /ABCSECRET123/);
  assert.match(lines[0], /<untrusted_content source="post">/);
  const huge = Array.from({ length: MAX_CANDIDATES }, (_, i) => ({ ...cand(`h${i}`), match: { ...cand('x').match, context: 'я'.repeat(400) } }));
  const cut = buildCandidateLines(huge);
  assert.ok(cut.shown.length < huge.length, 'лимит промпта обрезает хвост');
  assert.equal(cut.shown.length, cut.lines.length);
});
