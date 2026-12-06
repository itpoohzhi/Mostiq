import { listPins, pinEntity, unpinEntity } from './pins-store.js';
import { fail } from './util.js';

export const PIN_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/pins$/, name: 'listPins' },
  { method: 'POST', pattern: /^\/api\/v1\/pins$/, name: 'pinEntity' },
  { method: 'DELETE', pattern: /^\/api\/v1\/pins\/([^/]+)\/([^/]+)$/, name: 'unpinEntity' },
];
function decode(value) {
  try { return decodeURIComponent(value); } catch { throw fail(400, 'INVALID_PIN_PATH', 'Некорректный путь'); }
}
export function registerPinRoutes({ db, now = Date.now, emit = () => {} }) {
  const reply = (result) => {
    if (result.changed) emit('pins.changed', { entityType: result.entityType, entityId: result.entityId, pinned: result.pinned, pinnedAt: result.pinnedAt ?? null });
    return { status: 200, body: result };
  };
  return {
    listPins: ({ query }) => ({ status: 200, body: { pins: listPins(db, { entityType: query.get('entityType') ?? undefined }) } }),
    pinEntity: ({ body }) => reply(pinEntity(db, { entityType: body?.entityType, entityId: body?.entityId, now: now() })),
    unpinEntity: ({ params }) => reply(unpinEntity(db, { entityType: decode(params[0]), entityId: decode(params[1]) })),
  };
}
