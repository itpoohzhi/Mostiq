// HTTP-роуты локального чата по thread/DM и настроек agent-home/AGENTS.md.
import { clearChatSession, getChatSession, getOrCreateChatSession, listChatMessages } from './chat-store.js';
import {
  compactSessionWithLlm,
  getAgentHomeSettings,
  readConfiguredAgentsFile,
  saveConfiguredAgentsFile,
  sendChatMessage,
  sendChatMessageAsync,
  getActiveChatTurn,
  updateAgentHomeSettings,
} from './chat-service.js';
import { clampInt, str } from './util.js';

export const CHAT_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/messages$/, name: 'getChatMessagesById' },
  { method: 'POST', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/messages$/, name: 'postChatMessageById' },
  { method: 'POST', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/clear$/, name: 'clearChatById' },
  { method: 'POST', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/compact$/, name: 'compactChatById' },
  { method: 'GET', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/([^/]+)$/, name: 'getChatSessionByScope' },
  { method: 'POST', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/([^/]+)\/messages$/, name: 'postChatMessageByScope' },
  { method: 'POST', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/([^/]+)\/clear$/, name: 'clearChatByScope' },
  { method: 'POST', pattern: /^\/api\/v1\/chat\/sessions\/([^/]+)\/([^/]+)\/compact$/, name: 'compactChatByScope' },
  { method: 'GET', pattern: /^\/api\/v1\/settings\/agent-home$/, name: 'getAgentHomeSettings' },
  { method: 'PUT', pattern: /^\/api\/v1\/settings\/agent-home$/, name: 'putAgentHomeSettings' },
  { method: 'PATCH', pattern: /^\/api\/v1\/settings\/agent-home$/, name: 'patchAgentHomeSettings' },
  { method: 'GET', pattern: /^\/api\/v1\/agent-home\/AGENTS\.md$/, name: 'getAgentHomeAgentsMd' },
  { method: 'PUT', pattern: /^\/api\/v1\/agent-home\/AGENTS\.md$/, name: 'putAgentHomeAgentsMd' },
];

const ok = (body) => ({ status: 200, body });
const decodeSeg = (raw) => { try { return decodeURIComponent(str(raw)); } catch { return str(raw); } };

function listOpts(query) {
  return {
    generation: query?.has('generation') ? Number(query.get('generation')) : null,
    afterSeq: query?.has('after_seq') ? Number(query.get('after_seq')) : 0,
    afterId: query?.has('after_id') ? Number(query.get('after_id')) : 0,
    limit: query?.has('limit') ? clampInt(query.get('limit'), 1, 200, 150) : 150,
  };
}

function resolveScopeSession(db, params, body, query, now) {
  return getOrCreateChatSession(db, {
    scopeKind: decodeSeg(params[0]),
    scopeId: decodeSeg(params[1]),
    channelId: str(body?.channel_id ?? query?.get('channel_id')),
    now: now(),
  });
}

export function registerChatRoutes(deps) {
  const { db, now = Date.now, emit } = deps;
  const updateHome = ({ body }) => ok(updateAgentHomeSettings(db, body || {}, { now, emit }));
  const send = async (body, query, opts) => {
    const asyncTurn = query?.get('async') === '1' || body?.async === true;
    return { status: asyncTurn ? 202 : 200, body: await (asyncTurn ? sendChatMessageAsync : sendChatMessage)(deps, opts) };
  };
  return {
    getChatSessionByScope: ({ params, query }) => {
      const session = resolveScopeSession(db, params, null, query, now);
      return ok({ session, ...listChatMessages(db, session.session_id, listOpts(query)), active_turn: getActiveChatTurn(session.session_id) });
    },
    getChatMessagesById: ({ params, query }) => {
      const session = getChatSession(db, decodeSeg(params[0]));
      return ok({ session, ...listChatMessages(db, session.session_id, listOpts(query)), active_turn: getActiveChatTurn(session.session_id) });
    },
    postChatMessageByScope: async ({ params, body, query }) => send(body, query, {
      scopeKind: decodeSeg(params[0]),
      scopeId: decodeSeg(params[1]),
      channelId: str(body?.channel_id),
      text: body?.text ?? body?.content ?? body?.message,
      clientMessageId: str(body?.client_message_id),
      expectedGeneration: body?.expected_generation,
    }),
    postChatMessageById: async ({ params, body, query }) => send(body, query, {
      sessionId: decodeSeg(params[0]),
      text: body?.text ?? body?.content ?? body?.message,
      clientMessageId: str(body?.client_message_id),
      expectedGeneration: body?.expected_generation,
    }),
    clearChatByScope: ({ params, body }) => {
      const session = resolveScopeSession(db, params, body, null, now);
      const cleared = clearChatSession(db, session.session_id, { now: now() });
      return ok({ ...cleared, session: cleared });
    },
    clearChatById: ({ params }) => {
      const cleared = clearChatSession(db, decodeSeg(params[0]), { now: now() });
      return ok({ ...cleared, session: cleared });
    },
    compactChatByScope: async ({ params, body }) => {
      const session = resolveScopeSession(db, params, body, null, now);
      return ok(await compactSessionWithLlm(deps, { sessionId: session.session_id, expectedGeneration: body?.expected_generation }));
    },
    compactChatById: async ({ params, body }) => ok(await compactSessionWithLlm(deps, {
      sessionId: decodeSeg(params[0]),
      expectedGeneration: body?.expected_generation,
    })),
    getAgentHomeSettings: () => ok(getAgentHomeSettings(db)),
    putAgentHomeSettings: updateHome,
    patchAgentHomeSettings: updateHome,
    getAgentHomeAgentsMd: () => ok(readConfiguredAgentsFile(db)),
    putAgentHomeAgentsMd: ({ body }) => ok(saveConfiguredAgentsFile(db, { content: body?.content, base_sha256: body?.base_sha256 })),
  };
}
