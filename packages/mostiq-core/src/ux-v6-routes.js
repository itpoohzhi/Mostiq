// Loopback HTTP-обработчики UX v6: GET /api/v1/teams и POST /api/v1/threads/:id/view.
import { listTeamsWithCounts } from './teams-store.js';
import { markThreadViewed } from './thread-view.js';
import { str } from './util.js';

export const UX_V6_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/teams$/, name: 'listTeams' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/view$/, name: 'viewThread' },
];

const ok = (body) => ({ status: 200, body });
const decodeSeg = (raw) => { try { return decodeURIComponent(str(raw)); } catch { return str(raw); } };

export function registerUxV6Routes(deps = {}) {
  const { db, emit } = deps;
  return {
    listTeams: () => ok(listTeamsWithCounts(db)),
    viewThread: ({ params }) => ok(markThreadViewed(db, decodeSeg(params[0]), { emit })),
  };
}
