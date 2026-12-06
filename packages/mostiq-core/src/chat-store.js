// Персистентные изолированные chat-сессии (per-thread / per-dm), keyset-чтение, Clear с generation и compaction.
import { withTransaction } from './db.js';
import { clampInt, fail, jsonText, newId, num, parseJson, str } from './util.js';

export const CHAT_SCOPE_KINDS = Object.freeze(['thread', 'dm', 'channel', 'global']);
export const CHAT_ROLES = Object.freeze(['user', 'assistant', 'system', 'tool']);
export const DEFAULT_CHAT_MESSAGES_LIMIT = 150;
export const MAX_CHAT_MESSAGES_LIMIT = 200;

const schemaReady = new WeakSet();

function hasColumn(db, table, column) {
  return db.prepare('SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?').get(table, column) !== undefined;
}

export function ensureChatStoreSchema(db) {
  if (schemaReady.has(db)) return;
  if (!hasColumn(db, 'chat_messages', 'client_message_id')) {
    db.exec("ALTER TABLE chat_messages ADD COLUMN client_message_id TEXT NOT NULL DEFAULT ''");
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chat_msg_client_idem
    ON chat_messages(session_id, generation, client_message_id)
    WHERE client_message_id <> '';
  `);
  schemaReady.add(db);
}

function mapSession(row) {
  if (!row) return null;
  return {
    session_id: str(row.session_id),
    scope_kind: str(row.scope_kind),
    scope_id: str(row.scope_id),
    channel_id: str(row.channel_id),
    generation: num(row.generation, 1),
    compacted_through_seq: num(row.compacted_through_seq, 0),
    summary_text: str(row.summary_text),
    created_at: num(row.created_at, 0),
    updated_at: num(row.updated_at, 0),
  };
}

function mapMessage(row) {
  return {
    id: num(row.id),
    session_id: str(row.session_id),
    generation: num(row.generation, 1),
    seq: num(row.seq, 0),
    role: str(row.role),
    content: str(row.content),
    tool_calls: parseJson(row.tool_calls_json, []),
    tool_results: parseJson(row.tool_results_json, []),
    tokens_in: num(row.tokens_in, 0),
    tokens_out: num(row.tokens_out, 0),
    client_message_id: row.client_message_id ? str(row.client_message_id) : null,
    created_at: num(row.created_at, 0),
  };
}

function requireSessionRow(db, sessionId) {
  const sid = str(sessionId).trim();
  const row = sid ? db.prepare('SELECT * FROM chat_sessions WHERE session_id = ?').get(sid) : null;
  if (!row) throw fail(404, 'CHAT_SESSION_NOT_FOUND', `Чат-сессия ${sid} не найдена`);
  return row;
}

function assertExpectedGeneration(session, expectedGeneration) {
  if (expectedGeneration === undefined || expectedGeneration === null) return;
  const expected = Math.trunc(num(expectedGeneration, -1));
  const actual = num(session.generation, 1);
  if (expected !== actual) {
    throw fail(409, 'CHAT_GENERATION_CONFLICT', `Конфликт generation: ожидалось ${expected}, текущее ${actual}`);
  }
}

export function getChatSession(db, sessionId) {
  return mapSession(requireSessionRow(db, sessionId));
}

export function getOrCreateChatSession(db, { scopeKind, scopeId, channelId = '', now = Date.now() } = {}) {
  ensureChatStoreSchema(db);
  const kind = str(scopeKind).trim();
  if (!CHAT_SCOPE_KINDS.includes(kind)) {
    throw fail(400, 'INVALID_CHAT_SCOPE_KIND', `Недопустимый scope_kind: ${kind}`);
  }
  const sid = str(scopeId).trim() || (kind === 'global' ? 'workspace' : '');
  if (!sid) throw fail(400, 'INVALID_CHAT_SCOPE_ID', 'Обязателен scope_id');
  const chId = str(channelId).trim() || (kind === 'dm'
    ? (db.prepare('SELECT channel_id FROM threads WHERE id = ?').get(sid)?.channel_id || sid)
    : kind === 'channel' ? sid : '');
  const ts = Math.trunc(num(now, Date.now()));
  db.prepare(`
    INSERT INTO chat_sessions (session_id, scope_kind, scope_id, channel_id, generation, compacted_through_seq, summary_text, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, 0, '', ?, ?)
    ON CONFLICT(scope_kind, scope_id) DO NOTHING
  `).run(newId('chat'), kind, sid, chId, ts, ts);
  const row = db.prepare('SELECT * FROM chat_sessions WHERE scope_kind = ? AND scope_id = ?').get(kind, sid);
  return mapSession(row);
}

export function listChatMessages(db, sessionId, { generation = null, afterSeq = 0, afterId = 0, limit = DEFAULT_CHAT_MESSAGES_LIMIT } = {}) {
  const session = requireSessionRow(db, sessionId);
  const currentGen = num(session.generation, 1);
  const targetGen = generation !== null && generation !== undefined ? Math.max(1, Math.trunc(num(generation, currentGen))) : currentGen;
  const max = clampInt(limit, 1, MAX_CHAT_MESSAGES_LIMIT, DEFAULT_CHAT_MESSAGES_LIMIT);
  const seqCursor = Math.max(0, Math.trunc(num(afterSeq, 0)));
  const idCursor = Math.max(0, Math.trunc(num(afterId, 0)));
  const rows = idCursor > 0
    ? db.prepare(`SELECT * FROM chat_messages WHERE session_id = ? AND generation = ? AND (seq > ? OR (seq = ? AND id > ?)) ORDER BY seq ASC, id ASC LIMIT ?`)
      .all(session.session_id, targetGen, seqCursor, seqCursor, idCursor, max + 1)
    : db.prepare(`SELECT * FROM chat_messages WHERE session_id = ? AND generation = ? AND seq > ? ORDER BY seq ASC, id ASC LIMIT ?`)
      .all(session.session_id, targetGen, seqCursor, max + 1);
  const hasMore = rows.length > max;
  const messages = (hasMore ? rows.slice(0, max) : rows).map(mapMessage);
  const tail = messages.length ? messages[messages.length - 1] : null;
  return {
    session_id: str(session.session_id),
    generation: targetGen,
    session_generation: currentGen,
    compacted_through_seq: targetGen === currentGen ? num(session.compacted_through_seq, 0) : 0,
    summary_text: targetGen === currentGen ? str(session.summary_text) : '',
    messages,
    has_more: hasMore,
    next_after_seq: tail ? tail.seq : seqCursor,
    next_after_id: tail ? tail.id : idCursor,
  };
}

export function appendChatMessage(db, {
  sessionId, expectedGeneration, role, content = '',
  toolCalls = [], toolResults = [], tokensIn = 0, tokensOut = 0,
  clientMessageId = '', now = Date.now(),
} = {}) {
  ensureChatStoreSchema(db);
  const normRole = str(role).trim();
  if (!CHAT_ROLES.includes(normRole)) throw fail(400, 'INVALID_CHAT_ROLE', `Недопустимая роль: ${normRole}`);
  const cmid = str(clientMessageId).trim();
  const ts = Math.trunc(num(now, Date.now()));
  return withTransaction(db, () => {
    const session = requireSessionRow(db, sessionId);
    assertExpectedGeneration(session, expectedGeneration);
    const gen = num(session.generation, 1);
    if (cmid) {
      const existing = db.prepare('SELECT * FROM chat_messages WHERE session_id = ? AND generation = ? AND client_message_id = ? LIMIT 1')
        .get(session.session_id, gen, cmid);
      if (existing) return mapMessage(existing);
    }
    const nextSeq = num(db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM chat_messages WHERE session_id = ? AND generation = ?').get(session.session_id, gen)?.m, 0) + 1;
    const info = db.prepare(`
      INSERT INTO chat_messages (session_id, generation, seq, role, content, tool_calls_json, tool_results_json, tokens_in, tokens_out, created_at, client_message_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      session.session_id, gen, nextSeq, normRole, str(content),
      jsonText(Array.isArray(toolCalls) ? toolCalls : [], []),
      jsonText(Array.isArray(toolResults) ? toolResults : [], []),
      Math.max(0, Math.trunc(num(tokensIn, 0))), Math.max(0, Math.trunc(num(tokensOut, 0))),
      ts, cmid,
    );
    db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE session_id = ?').run(ts, session.session_id);
    return mapMessage(db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(Number(info.lastInsertRowid)));
  });
}

export function clearChatSession(db, sessionId, { now = Date.now() } = {}) {
  ensureChatStoreSchema(db);
  const ts = Math.trunc(num(now, Date.now()));
  return withTransaction(db, () => {
    const session = requireSessionRow(db, sessionId);
    db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(session.session_id);
    db.prepare('DELETE FROM chat_compactions WHERE session_id = ?').run(session.session_id);
    db.prepare(`
      UPDATE chat_sessions
      SET generation = generation + 1, compacted_through_seq = 0, summary_text = '', updated_at = ?
      WHERE session_id = ?
    `).run(ts, session.session_id);
    return mapSession(requireSessionRow(db, session.session_id));
  });
}

export function compactChatSession(db, { sessionId, expectedGeneration, throughSeq, summaryText = '', now = Date.now() } = {}) {
  ensureChatStoreSchema(db);
  const ts = Math.trunc(num(now, Date.now()));
  return withTransaction(db, () => {
    const session = requireSessionRow(db, sessionId);
    assertExpectedGeneration(session, expectedGeneration);
    const seq = Math.trunc(num(throughSeq, -1));
    if (seq < 0 || seq < num(session.compacted_through_seq, 0)) {
      throw fail(400, 'INVALID_COMPACTION_SEQ', `Некорректный throughSeq: ${throughSeq}`);
    }
    const gen = num(session.generation, 1);
    const summary = str(summaryText);
    const info = db.prepare(`
      INSERT INTO chat_compactions (session_id, generation, compacted_through_seq, summary_text, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(session.session_id, gen, seq, summary, ts);
    db.prepare('UPDATE chat_sessions SET compacted_through_seq = ?, summary_text = ?, updated_at = ? WHERE session_id = ?')
      .run(seq, summary, ts, session.session_id);
    return { ...mapSession(requireSessionRow(db, session.session_id)), compaction_id: Number(info.lastInsertRowid) };
  });
}
