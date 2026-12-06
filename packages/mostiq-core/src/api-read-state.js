// UX-v19 REQ-05: HTTP-обработчики локального прочтения (watermark). Переопределяют viewThread/channelAction_view.
// Только локальная SQLite — ни одного write-запроса в Mattermost.
import { markChannelViewed } from './read-watermark.js';
import { markThreadViewed } from './thread-view.js';
import { num, str } from './util.js';

const decodeSeg = (raw) => { try { return decodeURIComponent(str(raw)); } catch { return str(raw); } };
const ok = (body) => ({ status: 200, body });

export function createReadStateHandlers(deps = {}) {
  const { db, emit } = deps;
  const nowFn = () => (typeof deps.now === 'function' ? deps.now() : Date.now());
  return {
    // POST /api/v1/threads/:id/view → threads.updated (+ channels.updated для ЛС)
    viewThread: ({ params, body = {} }) => ok(markThreadViewed(db, decodeSeg(params[0]), { emit, upTo: num(body?.up_to, 0), now: nowFn() })),
    // POST /api/v1/channels/:id/view → channels.updated + threads.updated
    channelAction_view: ({ params, body = {} }) => {
      const result = markChannelViewed(db, decodeSeg(params[0]), { upTo: num(body?.up_to, 0), now: nowFn() });
      if (result.ok) {
        emit?.('channels.updated', { channel_id: result.channel_id });
        emit?.('threads.updated', { channel_id: result.channel_id });
      }
      return ok(result);
    },
  };
}
