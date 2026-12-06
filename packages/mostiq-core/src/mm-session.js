// Подключение к корпоративному Mattermost: строго Read-Only (только GET),
// хранение сессионного токена (MMAUTHTOKEN) на локальном APFS (0600), без утечек в API.
import { getMeta, setMeta } from './db.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { readSecretFile, writeSecretFile, deleteSecretFile, hasSecretFile } from './secret-store.js';
import { writeIdentity, clearIdentity, readSessionEpoch } from './identity.js';
import { ensureTeamsSchema, upsertTeam } from './teams-store.js';
import { collectIncompleteThreadIds, backfillThreadFromMm, syncTeamCategoriesRo } from './mm-thread-backfill.js';
import { upsertMmPostsBatch } from './mm-post-upsert.js';
import { fetchTeamChannelsPaged, pickPreloadChannels } from './mm-channel-sync.js';
import { createUserResolver } from './user-resolver.js';
import { str, num, fail, clampInt } from './util.js';

const sessionUserResolvers = new WeakMap();
function getSessionResolver(db, postUsersByIds) {
  if (typeof postUsersByIds !== 'function') return null;
  let entry = sessionUserResolvers.get(db);
  if (!entry || entry.postUsersByIds !== postUsersByIds) {
    entry = { postUsersByIds, resolver: createUserResolver({ postUsersByIds }) };
    sessionUserResolvers.set(db, entry);
  }
  return entry.resolver;
}

export const DEFAULT_MM_URL = 'https://mm.sberdevices.ru';
const MM_TOKEN_FILE = 'mm-session-token';

export function assertSafeMmUrl(raw) {
  const text = str(raw || DEFAULT_MM_URL).trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw fail(400, 'MM_BAD_URL', `Некорректный URL Mattermost: ${raw}`);
  }
  if (!url.hostname || url.username || url.password) {
    throw fail(400, 'MM_UNSAFE_URL', 'URL Mattermost не должен содержать credentials');
  }
  const isLoopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw fail(400, 'MM_BAD_PROTOCOL', 'Разрешён только HTTPS (или loopback HTTP для тестов)');
  }
  return url.origin;
}

export async function mmFetchGet(mmOrigin, apiPath, token, { fetchImpl = globalThis.fetch, method = 'GET', timeoutMs = 15000 } = {}) {
  if (String(method).toUpperCase() !== 'GET') {
    throw fail(403, 'MM_READONLY_VIOLATION', 'Запрещены любые write-запросы к Mattermost');
  }
  const rel = str(apiPath);
  if (!rel.startsWith('/api/v4/')) {
    throw fail(400, 'MM_BAD_API_PATH', 'Разрешены только пути /api/v4/...');
  }
  const origin = assertSafeMmUrl(mmOrigin);
  const url = new URL(rel, origin);
  if (url.origin !== origin) throw fail(400, 'MM_BAD_API_PATH', 'Смена origin запрещена');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: {
        authorization: `Bearer ${str(token)}`,
        accept: 'application/json',
      },
      redirect: 'error',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw fail(res.status === 401 ? 401 : 502, 'MM_API_ERROR', `Mattermost API ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function getMmSession(db, dataDir) {
  const mmUrl = str(getAppSetting(db, 'mm_url', DEFAULT_MM_URL), DEFAULT_MM_URL);
  const user = getAppSetting(db, 'mm_user', null);
  const lastSyncAt = num(getAppSetting(db, 'mm_last_sync_at', 0), 0);
  const hasSession = hasSecretFile(dataDir, MM_TOKEN_FILE);
  return {
    mm_url: mmUrl,
    has_session: hasSession,
    status: hasSession ? 'connected' : 'disconnected',
    user: hasSession ? user : null,
    last_sync_at: lastSyncAt,
  };
}

export async function saveMmSession(db, dataDir, payload = {}, { fetchImpl = globalThis.fetch } = {}) {
  const prevUrl = str(getAppSetting(db, 'mm_url', DEFAULT_MM_URL), DEFAULT_MM_URL);
  const mmUrl = assertSafeMmUrl(payload.mm_url || payload.mmUrl || prevUrl);
  const originChanged = new URL(mmUrl).origin !== new URL(assertSafeMmUrl(prevUrl)).origin;
  const token = str(payload.token).trim();
  if (originChanged && !token) {
    deleteSecretFile(dataDir, MM_TOKEN_FILE);
    setAppSetting(db, 'mm_user', null);
    throw fail(401, 'MM_ORIGIN_CHANGED', 'Origin Mattermost изменён: требуется новый токен');
  }
  const activeToken = token || readSecretFile(dataDir, MM_TOKEN_FILE);
  if (!activeToken) {
    setAppSetting(db, 'mm_url', mmUrl);
    return getMmSession(db, dataDir);
  }
  let user = payload.user && typeof payload.user === 'object' ? payload.user : null;
  if (!user && payload.verify !== false) {
    const me = await mmFetchGet(mmUrl, '/api/v4/users/me', activeToken, { fetchImpl });
    user = {
      id: str(me.id), username: str(me.username), email: str(me.email),
      nickname: str(me.nickname), first_name: str(me.first_name), last_name: str(me.last_name),
    };
  }
  setAppSetting(db, 'mm_url', mmUrl);
  if (token) writeSecretFile(dataDir, MM_TOKEN_FILE, token);
  if (user) {
    setAppSetting(db, 'mm_user', user);
    if (user.id) {
      db.prepare(`INSERT INTO users(id,username,first_name,last_name,display_name,nickname) VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, last_name=excluded.last_name, display_name=excluded.display_name, nickname=excluded.nickname`)
        .run(user.id, str(user.username), str(user.first_name), str(user.last_name), `${str(user.first_name)} ${str(user.last_name)}`.trim() || str(user.username), str(user.nickname));
      if (!str(getMeta(db, 'me_user_id'))) {
        writeIdentity(db, user.id);
      } else {
        setAppSetting(db, 'mm_me_user_id', user.id);
      }
    }
  }
  return getMmSession(db, dataDir);
}

export async function restoreMmSession(db, dataDir, { fetchImpl = globalThis.fetch } = {}) {
  const session = getMmSession(db, dataDir);
  if (!session.has_session) return session;
  try {
    return await saveMmSession(db, dataDir, { mm_url: session.mm_url, verify: true }, { fetchImpl });
  } catch {
    return session;
  }
}

export function clearMmSession(db, dataDir) {
  deleteSecretFile(dataDir, MM_TOKEN_FILE);
  setAppSetting(db, 'mm_user', null);
  clearIdentity(db);
  sessionUserResolvers.delete(db);
  return getMmSession(db, dataDir);
}

export async function syncMmReadOnly(db, dataDir, { fetchImpl = globalThis.fetch, postUsersByIds = null, maxTeams = 8, maxChannels = 10, perPage = 30, team_id = '', teamId = '' } = {}) {
  const startEpoch = readSessionEpoch(db);
  const session = getMmSession(db, dataDir);
  const token = readSecretFile(dataDir, MM_TOKEN_FILE);
  if (!token) throw fail(401, 'MM_NOT_CONNECTED', 'Сессия Mattermost не подключена');
  const mmUrl = assertSafeMmUrl(session.mm_url);
  ensureTeamsSchema(db);
  const me = await mmFetchGet(mmUrl, '/api/v4/users/me', token, { fetchImpl });
  const teams = await mmFetchGet(mmUrl, '/api/v4/users/me/teams', token, { fetchImpl });
  const availableTeams = Array.isArray(teams) ? teams : [];
  const requestedTeam = str(team_id || teamId).trim();
  if (requestedTeam) {
    if (!/^[a-z0-9_-]{4,64}$/i.test(requestedTeam)) {
      throw fail(400, 'INVALID_TEAM_ID', 'Некорректный идентификатор пространства');
    }
    if (!availableTeams.some((team) => str(team.id) === requestedTeam)) {
      throw fail(404, 'TEAM_NOT_FOUND', 'Пространство не найдено в текущей сессии MM');
    }
  }
  let channelsSynced = 0;
  let postsSynced = 0;
  let teamsSynced = 0;
  let truncated = false;
  const insCh = db.prepare(`INSERT INTO channels(id,team_id,type,name,resolved_display_name,peer_user_id)
    VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
    peer_user_id=COALESCE(excluded.peer_user_id, channels.peer_user_id),
    team_id=CASE WHEN excluded.type IN ('D','G') THEN '' ELSE COALESCE(NULLIF(excluded.team_id,''), channels.team_id) END,
    name=excluded.name,
    resolved_display_name=CASE
      WHEN excluded.type='D' AND excluded.resolved_display_name LIKE '%\\_\\_%' ESCAPE '\\' AND COALESCE(NULLIF(channels.display_name,''), NULLIF(channels.resolved_display_name,'')) IS NOT NULL
      THEN COALESCE(NULLIF(channels.display_name,''), channels.resolved_display_name)
      ELSE excluded.resolved_display_name
    END`);
  const upsertUser = db.prepare(`INSERT INTO users(id,username,first_name,last_name,display_name,nickname,is_bot) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, last_name=excluded.last_name, display_name=excluded.display_name, nickname=excluded.nickname, is_bot=excluded.is_bot`);
  const teamLimit = clampInt(maxTeams, 1, 20, 8);
  const postsPreloadLimit = clampInt(maxChannels, 1, 30, 10);
  const pageLimit = clampInt(perPage, 1, 100, 30);

  const syncedTeams = (requestedTeam ? availableTeams.filter((team) => str(team.id) === requestedTeam) : availableTeams).slice(0, teamLimit);
  const assertActive = () => { if (startEpoch !== readSessionEpoch(db)) throw fail(409, 'STALE_SESSION_EPOCH', 'Сессия Mattermost изменена'); };
  for (let teamIdx = 0; teamIdx < syncedTeams.length; teamIdx += 1) {
    const team = syncedTeams[teamIdx];
    if (upsertTeam(db, team, { sortOrder: teamIdx, now: Date.now() })) teamsSynced += 1;
    let paged;
    try {
      paged = await fetchTeamChannelsPaged((path) => mmFetchGet(mmUrl, path, token, { fetchImpl }), str(team.id), { assertActive });
    } catch (error) {
      if (startEpoch !== readSessionEpoch(db)) return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH' };
      throw error;
    }
    truncated = truncated || Boolean(paged.truncated);
    const list = Array.isArray(paged.channels) ? paged.channels : [];
    const resolver = getSessionResolver(db, postUsersByIds);
    if (resolver) {
      const missingPeerIds = [];
      for (const ch of list) {
        if (str(ch.type) === 'D' && (!ch.display_name || ch.name.includes('__'))) {
          const peerId = str(ch.name).split('__').find((p) => p && p !== str(me?.id));
          if (peerId && !db.prepare('SELECT id FROM users WHERE id = ?').get(peerId)) missingPeerIds.push(peerId);
        }
      }
      if (missingPeerIds.length > 0) {
        const resolvedPeers = await resolver.resolveMany(missingPeerIds);
        for (const peer of resolvedPeers.values()) {
          if (peer?.id) upsertUser.run(peer.id, str(peer.username), str(peer.first_name), str(peer.last_name), `${str(peer.first_name)} ${str(peer.last_name)}`.trim() || str(peer.username), str(peer.nickname), peer.is_bot ? 1 : 0);
        }
      }
    }
    const preloadIds = new Set(pickPreloadChannels(list, postsPreloadLimit).map((ch) => str(ch.id)));
    for (const ch of list) {
      let label = str(ch.display_name || ch.name);
      if (str(ch.type) === 'D' && (!ch.display_name || ch.name.includes('__'))) {
        const peerId = str(ch.name).split('__').find((p) => p && p !== str(me?.id));
        if (peerId) {
          let peer = db.prepare('SELECT * FROM users WHERE id = ?').get(peerId);
          if (!peer && !resolver) {
            try {
              peer = await mmFetchGet(mmUrl, `/api/v4/users/${encodeURIComponent(peerId)}`, token, { fetchImpl });
              if (peer?.id) upsertUser.run(peer.id, str(peer.username), str(peer.first_name), str(peer.last_name), `${str(peer.first_name)} ${str(peer.last_name)}`.trim() || str(peer.username), str(peer.nickname), peer.is_bot ? 1 : 0);
            } catch { /* fallback to existing label */ }
          }
          const nice = peer ? (`${str(peer.first_name)} ${str(peer.last_name)}`.trim() || str(peer.nickname) || str(peer.display_name) || str(peer.username)) : '';
          if (nice) label = nice;
        }
      }

      if (startEpoch !== readSessionEpoch(db)) {
        return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH' };
      }
      const chType = str(ch.type, 'O');
      const chTeamId = (chType === 'D' || chType === 'G') ? '' : str(ch.team_id || team.id);
      // REQ-01: для ЛС фиксируем собеседника (имя «uid1__uid2» без me), чтобы список тредов показывал ФИО и аватар.
      const dmParts = chType === 'D' ? str(ch.name).split('__').filter(Boolean) : [];
      const dmPeer = dmParts.find((p) => p !== str(me?.id)) || dmParts[0] || null;
      insCh.run(ch.id, chTeamId, chType, str(ch.name), label, dmPeer);
      channelsSynced += 1;
      if (!preloadIds.has(str(ch.id))) continue;
      const postData = await mmFetchGet(mmUrl, `/api/v4/channels/${encodeURIComponent(ch.id)}/posts?per_page=${pageLimit}`, token, { fetchImpl });
      if (startEpoch !== readSessionEpoch(db)) {
        return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH' };
      }
      const postMap = postData?.posts && typeof postData.posts === 'object' ? postData.posts : {};
      const orderIds = Array.isArray(postData?.order) ? [...postData.order].reverse() : Object.keys(postMap);
      const posts = orderIds.map((id) => postMap[id]).filter(Boolean).sort((a, b) => num(a.create_at) - num(b.create_at));
      // Идемпотентный upsert постов/тредов/FTS вынесен в mm-post-upsert.js (общий с WS и backfill).
      // RC-2: исторический sync/реконнект никогда не раздувает unread (счётчик ведёт только live WS).
      const batch = upsertMmPostsBatch(db, posts, { meId: str(me?.id), incrementUnread: false });
      postsSynced += num(batch.inserted, 0);
    }
    await syncTeamCategoriesRo(db, str(team.id), { mmUrl, token, fetchImpl });
  }
  const incompleteIds = collectIncompleteThreadIds(db, 20);
  for (const tid of incompleteIds) {
    if (startEpoch !== readSessionEpoch(db)) return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH' };
    try {
      const bf = await backfillThreadFromMm(db, tid, { mmUrl, token, fetchImpl });
      postsSynced += num(bf?.inserted, 0);
    } catch { /* non-fatal per thread */ }
  }
  if (startEpoch !== readSessionEpoch(db)) {
    return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH' };
  }
  const nowTs = Date.now();
  setAppSetting(db, 'mm_last_sync_at', nowTs);
  if (me?.id) {
    if (!str(getMeta(db, 'me_user_id'))) {
      writeIdentity(db, str(me.id), { epoch: readSessionEpoch(db), expectedEpoch: startEpoch });
    } else if (startEpoch === readSessionEpoch(db)) {
      setAppSetting(db, 'mm_me_user_id', str(me.id));
    }
  }
  return { ok: true, teams: availableTeams, teams_synced: teamsSynced, channels_synced: channelsSynced, posts_synced: postsSynced, truncated, last_sync_at: nowTs };
}
