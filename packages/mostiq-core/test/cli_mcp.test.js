// Интеграционные тесты mm-cli и mm-mcp поверх контрактного stub API mm-core.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startStub } from './helpers/mm_stub_server.js';
import { runCli, runNode, startMcp, withMcp, MCP_PATH } from './helpers/mm_proc.js';

let stub;
let alt;

before(async () => {
  stub = await startStub();
  alt = await startStub({ tokenFile: 'api-token' });
});

after(async () => {
  await stub.close();
  await alt.close();
});

test('cli: health --json отдаёт валидный JSON и код 0', async () => {
  const r = await runCli(['health', '--json'], stub);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json().ok, true);
});

test('cli: inbox --tab mentions --json фильтрует вкладку', async () => {
  const r = await runCli(['inbox', '--tab', 'mentions', '--json'], stub);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json().tab, 'mentions');
  assert.deepEqual(r.json().items.map((i) => i.id), ['t1']);
});

test('cli: человекочитаемый вывод inbox содержит заголовок треда', async () => {
  const r = await runCli(['inbox', '--pretty'], stub);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /inbox all: 2/);
  assert.match(r.stdout, /Релиз 1\.2/);
});

test('cli: search --json находит тред по слову', async () => {
  const r = await runCli(['search', 'релиз', '--json'], stub);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.json().results.some((t) => t.id === 't1'));
});

test('cli: thread и explain возвращают данные треда', async () => {
  const thread = await runCli(['thread', 't1', '--json'], stub);
  assert.equal(thread.code, 0, thread.stderr);
  assert.equal(thread.json().id, 't1');
  const explain = await runCli(['explain', 't1', '--json'], stub);
  assert.equal(explain.code, 0, explain.stderr);
  assert.equal(explain.json().reasons[0].rule, 'mention');
});

test('cli: passport set --lock защищает заголовок от enrich', async () => {
  const set = await runCli(['passport', 'set', 't2', '--title', 'Мой заголовок', '--lock', '--json'], stub);
  assert.equal(set.code, 0, set.stderr);
  assert.equal(set.json().title_locked, 1);
  assert.equal(set.json().title_source, 'manual');
  const enrich = await runCli(['passport', 'enrich', 't2', '--json'], stub);
  assert.equal(enrich.code, 0, enrich.stderr);
  assert.equal(enrich.json().skipped, true);
  assert.equal(enrich.json().title, 'Мой заголовок');
});

test('cli: mute/undo/unmute/replay работают через API', async () => {
  const mute = await runCli(['mute', 'thread', 't2', '--reason', 'шум', '--json'], stub);
  assert.equal(mute.code, 0, mute.stderr);
  const undo = await runCli(['undo', mute.json().auditId, '--json'], stub);
  assert.equal(undo.code, 0, undo.stderr);
  assert.equal(undo.json().undone, true);
  const mute2 = await runCli(['mute', 'user', 'bob', '--json'], stub);
  assert.equal(mute2.code, 0, mute2.stderr);
  const unmute = await runCli(['unmute', '--rule', mute2.json().ruleId, '--json'], stub);
  assert.equal(unmute.code, 0, unmute.stderr);
  assert.equal(unmute.json().removed, true);
  const replay = await runCli(['replay', '--dry-run', '--limit', '5', '--json'], stub);
  assert.equal(replay.code, 0, replay.stderr);
  assert.equal(replay.json().dryRun, true);
});

test('cli: код 2 при ошибках использования', async () => {
  const cases = [[], ['nope'], ['thread'], ['search'], ['passport'], ['passport', 'set', 't1'], ['mute'], ['undo']];
  for (const args of cases) {
    const r = await runCli(args, stub);
    assert.equal(r.code, 2, `mm-cli ${args.join(' ')} -> ${r.code}: ${r.stderr}`);
  }
});

test('cli: --help и --version дают код 0', async () => {
  const help = await runCli(['--help'], stub);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /mostiq|mm-cli/);
  const version = await runCli(['--version'], stub);
  assert.equal(version.code, 0);
  assert.match(version.stdout, /mostiq-cli \d/);
});

test('cli: код 1 при 404 и 401', async () => {
  const missing = await runCli(['thread', 'nope', '--json'], stub);
  assert.equal(missing.code, 1);
  const badToken = await runCli(['inbox', '--json'], stub, { MM_CLIENT_TOKEN: 'wrong' });
  assert.equal(badToken.code, 1);
  assert.match(badToken.stderr, /401/);
});

test('cli: код 3 при недоступном mm-core', async () => {
  const r = await runCli(['health', '--json'], stub, { MM_CLIENT_URL: 'http://127.0.0.1:1' });
  assert.equal(r.code, 3);
  assert.match(r.stderr, /Транспорт/);
});

test('cli: URL из server.json и токен из api-token', async () => {
  const r = await runCli(['inbox', '--json'], alt, { MM_CLIENT_URL: '' });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json().tab, 'all');
});

test('cli: запрещает не-loopback адрес (защита корпоративного MM)', async () => {
  const r = await runCli(['health', '--url', 'https://mm.sberdevices.ru'], stub);
  assert.equal(r.code, 3);
  assert.match(r.stderr, /loopback/);
});

test('cli: к API не уходит небезопасных методов и внешних путей', async () => {
  assert.ok(stub.state.requests.length > 0);
  assert.ok(stub.state.requests.every((r) => r.method === 'GET' || r.method === 'POST'));
  assert.ok(stub.state.requests.every((r) => /^\/(api\/|health$|inbox|search|threads\/)/.test(r.path)));
});

test('mcp: initialize возвращает protocolVersion и serverInfo', async () => {
  const mcp = startMcp(stub);
  try {
    const res = await mcp.request('initialize', { protocolVersion: '2024-11-05', capabilities: {} });
    assert.equal(res.jsonrpc, '2.0');
    assert.equal(res.result.protocolVersion, '2024-11-05');
    assert.equal(res.result.serverInfo.name, 'mostiq-mcp');
    assert.ok(res.result.capabilities.tools);
  } finally {
    await mcp.close();
  }
});

test('mcp: tools/list содержит все 12 инструментов со схемами', async () => withMcp(stub, async (mcp) => {
  const res = await mcp.request('tools/list', {});
  const names = res.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'mm_enrich_passport', 'mm_explain_thread', 'mm_get_thread',
    'mm_inbox', 'mm_replay_rules', 'mm_search',
    'mostiq_channel_notifications', 'mostiq_detect_alerts',
    'mostiq_enrich_thread', 'mostiq_llm_settings',
    'mostiq_mark_visited', 'mostiq_me',
  ]);
  for (const tool of res.result.tools) assert.equal(tool.inputSchema.type, 'object');
}));

test('mcp: tools/call mm_inbox и mm_search', async () => withMcp(stub, async (mcp) => {
  const inbox = await mcp.request('tools/call', { name: 'mm_inbox', arguments: { tab: 'mentions' } });
  assert.equal(inbox.result.isError, false);
  assert.deepEqual(JSON.parse(inbox.result.content[0].text).items.map((i) => i.id), ['t1']);
  const search = await mcp.request('tools/call', { name: 'mm_search', arguments: { query: 'кофе' } });
  assert.ok(JSON.parse(search.result.content[0].text).results.some((t) => t.id === 't2'));
}));

test('mcp: tools/call mm_get_thread и mm_explain_thread', async () => withMcp(stub, async (mcp) => {
  const thread = await mcp.request('tools/call', { name: 'mm_get_thread', arguments: { threadId: 't1' } });
  assert.equal(JSON.parse(thread.result.content[0].text).id, 't1');
  const explain = await mcp.request('tools/call', { name: 'mm_explain_thread', arguments: { threadId: 't1' } });
  assert.equal(explain.result.structuredContent.threadId, 't1');
}));

test('mcp: mm_enrich_passport и mm_replay_rules', async () => withMcp(stub, async (mcp) => {
  const enrich = await mcp.request('tools/call', { name: 'mm_enrich_passport', arguments: { threadId: 't1' } });
  assert.equal(enrich.result.isError, false);
  assert.equal(JSON.parse(enrich.result.content[0].text).title_source, 'llm');
  const replay = await mcp.request('tools/call', { name: 'mm_replay_rules', arguments: { dryRun: true, limit: 3 } });
  assert.equal(JSON.parse(replay.result.content[0].text).dryRun, true);
}));

test('mcp: ошибки -32601/-32602 и isError для 404', async () => withMcp(stub, async (mcp) => {
  const unknownMethod = await mcp.request('no/such/method', {});
  assert.equal(unknownMethod.error.code, -32601);
  const unknownTool = await mcp.request('tools/call', { name: 'mm_nope', arguments: {} });
  assert.equal(unknownTool.error.code, -32602);
  const noArg = await mcp.request('tools/call', { name: 'mm_search', arguments: {} });
  assert.equal(noArg.error.code, -32602);
  const missing = await mcp.request('tools/call', { name: 'mm_get_thread', arguments: { threadId: 'nope' } });
  assert.equal(missing.result.isError, true);
}));

test('mcp: notifications без ответа, ping отвечает', async () => withMcp(stub, async (mcp) => {
  mcp.notify('notifications/initialized');
  const pong = await mcp.request('ping', {});
  assert.deepEqual(pong.result, {});
  assert.equal(mcp.received().length, 2);
}));

test('mcp: код 3 при не-loopback MM_CLIENT_URL', async () => {
  const r = await runNode(MCP_PATH, [], { MM_CLIENT_URL: 'https://mm.sberdevices.ru', MM_CLIENT_DATA_DIR: stub.dir });
  assert.equal(r.code, 3);
  assert.match(r.stderr, /loopback/);
});
