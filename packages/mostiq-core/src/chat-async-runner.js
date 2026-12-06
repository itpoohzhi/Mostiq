// Один активный ход на сессию; завершённый ход хранится до следующего запроса этой сессии.
import { randomUUID } from 'node:crypto';
import { fail } from './util.js';

const activeTurns = new Map();
export const getActiveTurn = (sessionId) => activeTurns.get(sessionId) || null;
export function assertChatTurnIdle(sessionId) {
  if (getActiveTurn(sessionId)?.status === 'running') throw fail(409, 'CHAT_TURN_RUNNING', 'Ответ уже формируется');
}
export function startAsyncChatTurn(deps, { session, user_message, execute, complete }) {
  const sessionId = session.session_id;
  assertChatTurnIdle(sessionId);
  const turn = { turn_id: randomUUID(), session_id: sessionId, status: 'running', steps: [], started_at: Date.now(), finished_at: null, error: null };
  activeTurns.set(sessionId, turn);
  const emit = (event) => {
    if (event.type === 'tool_call' || event.type === 'tool_result') {
      const name = event.name ?? event.tool ?? turn.steps.find((s) => s.id === event.tool_call_id)?.name;
      event = { ...event, name, tool: name, ...(event.type === 'tool_result' ? { content: event.content ?? event.result, result: event.content ?? event.result } : {}) };
    }
    turn.steps.push(event);
    try { deps.emit?.('chat.updated', { session_id: sessionId, turn_id: turn.turn_id, status: turn.status, step: event }); }
    catch { /* Сбой подписчика не должен отменять сохранение ответа. */ }
  };
  Promise.resolve().then(() => execute(emit)).then((loop) => {
    complete(loop);
    turn.status = 'done'; turn.finished_at = Date.now();
    emit({ type: 'done', step: loop.steps });
  }).catch((err) => {
    turn.status = 'error'; turn.finished_at = Date.now();
    turn.error = { code: err?.code || 'CHAT_TURN_ERROR', message: 'Не удалось получить ответ модели' };
    emit({ type: 'error', step: turn.steps.at(-1)?.step || 0, error: turn.error });
  });
  return { accepted: true, turn_id: turn.turn_id, session, user_message, active_turn: turn };
}
