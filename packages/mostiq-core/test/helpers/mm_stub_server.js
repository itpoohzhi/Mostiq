// Контрактный stub HTTP API mm-core для интеграционных тестов CLI/MCP.
// Все файлы состояния создаются только в /tmp (никакого Google Drive).
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const STUB_TOKEN = 'stub-token-123';

function seedThreads() {
  return new Map([
    ['t1', {
      id: 't1',
      title: 'Релиз 1.2',
      channel: 'dev',
      tab: 'mentions',
      unread: 2,
      score: 0.9,
      messages: [{ id: 'm1', user: 'alice', text: '@me проверь релиз 1.2' }],
      passport: { title: 'Релиз 1.2', title_locked: 0, title_source: 'auto' },
    }],
    ['t2', {
      id: 't2',
      title: 'Флудилка',
      channel: 'random',
      tab: 'all',
      unread: 0,
      score: 0.1,
      messages: [{ id: 'm2', user: 'bob', text: 'кофе?' }],
      passport: { title: 'Флудилка', title_locked: 0, title_source: 'auto' },
    }],
  ]);
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function nextId(state, prefix) {
  state.seq += 1;
  return `${prefix}${state.seq}`;
}

function listInbox(state, url) {
  const tab = url.searchParams.get('tab') || 'all';
  const items = [...state.threads.values()].filter((t) => tab === 'all' || t.tab === tab);
  return { tab, items };
}

function searchThreads(state, url) {
  const query = (url.searchParams.get('q') || '').toLowerCase();
  const results = [...state.threads.values()].filter((t) => {
    const haystack = `${t.title} ${t.messages.map((m) => m.text).join(' ')}`.toLowerCase();
    return haystack.includes(query);
  });
  return { query, results };
}

function handleGet(state, url, res) {
  const p = url.pathname;
  if (p === '/health') return json(res, 200, { ok: true, status: 'ok', version: '0.1.0', readOnly: true });
  if (p === '/api/inbox') return json(res, 200, listInbox(state, url));
  if (p === '/api/search') return json(res, 200, searchThreads(state, url));
  const match = /^\/api\/threads\/([^/]+)(\/explain)?$/.exec(p);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const thread = state.threads.get(id);
    if (!thread) return json(res, 404, { error: 'thread_not_found' });
    if (match[2]) {
      return json(res, 200, {
        threadId: id,
        score: thread.score,
        reasons: [{ rule: 'mention', weight: 0.5, detail: 'прямое упоминание' }],
      });
    }
    return json(res, 200, thread);
  }
  return json(res, 404, { error: 'route_not_found' });
}

function applyPassport(state, id, enrich, body, res) {
  const thread = state.threads.get(id);
  if (!thread) return json(res, 404, { error: 'thread_not_found' });
  if (enrich) {
    if (thread.passport.title_locked) return json(res, 200, { threadId: id, ...thread.passport, skipped: true });
    thread.passport = { title: `LLM: ${thread.title}`, title_locked: 0, title_source: 'llm' };
    thread.title = thread.passport.title;
    return json(res, 200, { threadId: id, ...thread.passport, skipped: false });
  }
  if (thread.passport.title_locked && body.title !== thread.passport.title) {
    return json(res, 409, { error: 'title_locked' });
  }
  thread.passport = {
    title: String(body.title ?? thread.passport.title),
    title_locked: body.lock ? 1 : 0,
    title_source: 'manual',
  };
  thread.title = thread.passport.title;
  const auditId = nextId(state, 'a');
  state.audits.set(auditId, { kind: 'passport', threadId: id });
  return json(res, 200, { threadId: id, ...thread.passport, auditId });
}

function addRule(state, body, res) {
  if (!body.scope || !body.value) return json(res, 400, { error: 'bad_target' });
  const ruleId = nextId(state, 'r');
  state.rules.set(ruleId, { id: ruleId, scope: body.scope, value: body.value, reason: body.reason ?? null });
  const auditId = nextId(state, 'a');
  state.audits.set(auditId, { kind: 'mute', ruleId });
  return json(res, 200, { ruleId, scope: body.scope, value: body.value, auditId });
}

function removeRule(state, body, res) {
  const found = [...state.rules.values()].find((r) => r.scope === body.scope && r.value === body.value);
  const ruleId = body.ruleId || found?.id;
  if (!ruleId || !state.rules.has(ruleId)) return json(res, 404, { error: 'rule_not_found' });
  state.rules.delete(ruleId);
  const auditId = nextId(state, 'a');
  state.audits.set(auditId, { kind: 'unmute', ruleId });
  return json(res, 200, { removed: true, ruleId, auditId });
}

function undoAudit(state, auditId, res) {
  const entry = state.audits.get(auditId);
  if (!entry) return json(res, 404, { error: 'audit_not_found' });
  if (entry.kind === 'mute' && entry.ruleId) state.rules.delete(entry.ruleId);
  state.audits.delete(auditId);
  return json(res, 200, { undone: true, auditId });
}

function handlePost(state, url, body, res) {
  const p = url.pathname;
  const passport = /^\/api\/threads\/([^/]+)\/passport(\/enrich)?$/.exec(p);
  if (passport) return applyPassport(state, decodeURIComponent(passport[1]), Boolean(passport[2]), body, res);
  if (p === '/api/mute') return addRule(state, body, res);
  if (p === '/api/unmute') return removeRule(state, body, res);
  const undo = /^\/api\/undo\/([^/]+)$/.exec(p);
  if (undo) return undoAudit(state, decodeURIComponent(undo[1]), res);
  if (p === '/api/replay') {
    return json(res, 200, { replayed: state.threads.size, dryRun: body.dryRun === true, changes: [] });
  }
  return json(res, 404, { error: 'route_not_found' });
}

async function route(state, req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const url = new URL(req.url, 'http://127.0.0.1');
  state.requests.push({ method: req.method, path: url.pathname });
  const raw = Buffer.concat(chunks).toString('utf8');
  let body = {};
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      return json(res, 400, { error: 'bad_json' });
    }
  }
  if (url.pathname !== '/health' && req.headers.authorization !== `Bearer ${state.token}`) {
    return json(res, 401, { error: 'unauthorized' });
  }
  if (req.method === 'GET') return handleGet(state, url, res);
  if (req.method === 'POST') return handlePost(state, url, body, res);
  return json(res, 405, { error: 'method_not_allowed' });
}

export async function startStub({ token = STUB_TOKEN, tokenFile = 'api.token' } = {}) {
  const state = { threads: seedThreads(), rules: new Map(), audits: new Map(), requests: [], seq: 0, token };
  const server = http.createServer((req, res) => {
    route(state, req, res).catch(() => json(res, 500, { error: 'stub_failure' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = mkdtempSync(path.join(tmpdir(), 'mm-cli-mcp-'));
  writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ host: '127.0.0.1', port }));
  writeFileSync(path.join(dir, tokenFile), `${token}\n`);
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    dir,
    state,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
