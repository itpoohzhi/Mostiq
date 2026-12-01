// Подключение к корпоративному Mattermost: строго Read-Only (только GET),
// хранение сессионного токена (MMAUTHTOKEN) на локальном APFS (0600), без утечек в API.
import { getMeta, setMeta } from './db.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { readSecretFile, writeSecretFile, deleteSecretFile, hasSecretFile } from './secret-store.js';
import { writeIdentity, clearIdentity, readSessionEpoch } from './identity.js';
import { collectIncompleteThreadIds, backfillThreadFromMm, syncTeamCategoriesRo } from './mm-thread-backfill.js';
import { str, num, lower, jsonText, fail, clampInt } from './util.js';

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
  return getMmSession(db, dataDir);
}

export async function syncMmReadOnly(db, dataDir, { fetchImpl = globalThis.fetch, maxChannels = 10, perPage = 30 } = {}) {
  const startEpoch = readSessionEpoch(db);
  const session = getMmSession(db, dataDir);
  const token = readSecretFile(dataDir, MM_TOKEN_FILE);
  if (!token) throw fail(401, 'MM_NOT_CONNECTED', 'Сессия Mattermost не подключена');
  const mmUrl = assertSafeMmUrl(session.mm_url);
  const me = await mmFetchGet(mmUrl, '/api/v4/users/me', token, { fetchImpl });
  const teams = await mmFetchGet(mmUrl, '/api/v4/users/me/teams', token, { fetchImpl });
  let channelsSynced = 0;
  let postsSynced = 0;
  const maxSeqRow = db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM posts').get();
  let nextSeq = num(maxSeqRow?.max_seq, 0);
  const insCh = db.prepare(`INSERT INTO channels(id,type,name,resolved_display_name)
    VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,
    resolved_display_name=CASE
      WHEN excluded.type='D' AND excluded.resolved_display_name LIKE '%\\_\\_%' ESCAPE '\\' AND COALESCE(NULLIF(channels.display_name,''), NULLIF(channels.resolved_display_name,'')) IS NOT NULL
      THEN COALESCE(NULLIF(channels.display_name,''), channels.resolved_display_name)
      ELSE excluded.resolved_display_name
    END`);
  const upsertUser = db.prepare(`INSERT INTO users(id,username,first_name,last_name,display_name,nickname) VALUES(?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, last_name=excluded.last_name, display_name=excluded.display_name, nickname=excluded.nickname`);
  const insPost = db.prepare(`INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,NULL)
    ON CONFLICT(id) DO UPDATE SET props_json=excluded.props_json, file_ids_json=excluded.file_ids_json,
    message=excluded.message, message_lower=excluded.message_lower, update_at=MAX(posts.update_at, excluded.update_at)`);
  const upsertThread = db.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES(?,?,?,?,?,?,'[]',?,?,1,0,0)
    ON CONFLICT(id) DO UPDATE SET last_post_at=MAX(threads.last_post_at, excluded.last_post_at),
      reply_count=MAX(threads.reply_count, excluded.reply_count), unread_count=threads.unread_count+1`);
  const insFts = db.prepare(`INSERT OR IGNORE INTO posts_fts(post_id,thread_id,message_lower) VALUES(?,?,?)`);
  const chLimit = clampInt(maxChannels, 1, 30, 10);
  const pageLimit = clampInt(perPage, 1, 100, 30);

  for (const team of (Array.isArray(teams) ? teams.slice(0, 2) : [])) {
    const chs = await mmFetchGet(mmUrl, `/api/v4/users/me/teams/${encodeURIComponent(team.id)}/channels`, token, { fetchImpl });
    const list = Array.isArray(chs) ? chs.slice(0, chLimit) : [];
    for (const ch of list) {
      let label = str(ch.display_name || ch.name);
      if (str(ch.type) === 'D' && (!ch.display_name || ch.name.includes('__'))) {
        const peerId = str(ch.name).split('__').find((p) => p && p !== str(me?.id));
        if (peerId) {
          let peer = db.prepare('SELECT * FROM users WHERE id = ?').get(peerId);
          if (!peer) {
            try {
              peer = await mmFetchGet(mmUrl, `/api/v4/users/${encodeURIComponent(peerId)}`, token, { fetchImpl });
              if (peer?.id) upsertUser.run(peer.id, str(peer.username), str(peer.first_name), str(peer.last_name), `${str(peer.first_name)} ${str(peer.last_name)}`.trim() || str(peer.username), str(peer.nickname));
            } catch { /* fallback to existing label */ }
          }
          const nice = peer ? (`${str(peer.first_name)} ${str(peer.last_name)}`.trim() || str(peer.nickname) || str(peer.display_name) || str(peer.username)) : '';
          if (nice) label = nice;
        }
      }

      if (startEpoch !== readSessionEpoch(db)) {
        return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH' };
      }
      insCh.run(ch.id, str(ch.type, 'O'), str(ch.name), label);
      channelsSynced += 1;
      const postData = await mmFetchGet(mmUrl, `/api/v4/channels/${encodeURIComponent(ch.id)}/posts?per_page=${pageLimit}`, token, { fetchImpl });
      if (startEpoch !== readSessionEpoch(db)) {
        return { ok: false, stale: true, reason: 'STALE_SESSION_EPOCH' };
      }
      const postMap = postData?.posts && typeof postData.posts === 'object' ? postData.posts : {};
      const orderIds = Array.isArray(postData?.order) ? [...postData.order].reverse() : Object.keys(postMap);
      const posts = orderIds.map((id) => postMap[id]).filter(Boolean).sort((a, b) => num(a.create_at) - num(b.create_at));
      for (const p of posts) {
        const rootId = str(p.root_id);
        const tid = rootId || str(p.id);
        const msg = str(p.message);
        const msgLower = lower(msg);
        const rawProps = p.props && typeof p.props === 'object' && !Array.isArray(p.props) ? p.props : {};
        const cleanProps = {
          ...(typeof rawProps.reply_to_post_id === 'string' && rawProps.reply_to_post_id ? { reply_to_post_id: rawProps.reply_to_post_id } : {}),
          ...(rootId ? { root_id: rootId } : {}),
          ...(Array.isArray(rawProps.attachments) ? { attachments: rawProps.attachments } : {}),
        };
        const fileIds = Array.isArray(p.file_ids) ? p.file_ids.filter((v) => typeof v === 'string' && v) : [];
        const res = insPost.run(nextSeq + 1, p.id, tid, ch.id, str(p.user_id), num(p.create_at), num(p.update_at), msg, msgLower, str(p.type), jsonText(cleanProps, {}), jsonText(fileIds, []));
        if (res.changes > 0) {
          nextSeq += 1;
          postsSynced += 1;
          const ts = num(p.create_at);
          const knownReplyCount = num(p.reply_count, 0);
          upsertThread.run(tid, ch.id, tid, str(p.user_id), msg.slice(0, 120) || tid, knownReplyCount, ts, ts);
          try { insFts.run(p.id, tid, msgLower); } catch { /* fts optional */ }
        }
      }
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
  return { ok: true, channels_synced: channelsSynced, posts_synced: postsSynced, last_sync_at: nowTs };
}
