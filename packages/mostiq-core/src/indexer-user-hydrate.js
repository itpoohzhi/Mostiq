// Batch-гидратация неизвестных user_id через read-only POST /api/v4/users/ids (≤100 за запрос).
// Не вернувшиеся от MM id пишутся в user_hydrate_miss (TTL 6 ч), чтобы не долбить удалённых/ботов.
import { USERS_BATCH, USER_MISS_TTL_MS } from './indexer-plan.js';
import { str } from './util.js';

export async function hydrateUsers(ctx) {
  const ids = await ctx.store.unknownUserIds(USERS_BATCH, ctx.now(), USER_MISS_TTL_MS);
  if (!ids.length) return { requested: 0, found: 0, backlog: false };
  const list = await ctx.client.postUsersByIds(ids); // 5xx/401 пробрасываются: miss не пишем, чтобы повторить позже
  const users = [];
  const found = new Set();
  for (const u of Array.isArray(list) ? list : []) {
    const id = str(u?.id).trim();
    if (!id || found.has(id)) continue;
    found.add(id);
    users.push({
      id, username: str(u.username), first_name: str(u.first_name), last_name: str(u.last_name),
      nickname: str(u.nickname), is_bot: Boolean(u.is_bot),
    });
  }
  if (users.length) await ctx.store.upsertUsers(users);
  const missed = ids.filter((id) => !found.has(id));
  if (missed.length) await ctx.store.markUserMiss(missed, ctx.now());
  return { requested: ids.length, found: users.length, backlog: ids.length >= USERS_BATCH };
}
