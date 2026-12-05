// REQ-07/REQ-08: фильтр вкладки «Треды» и счётчики вкладок {all, unreads, favorites}. Только SELECT.
import { teamThreadJoin } from './channel-tree.js';
import { queryCrtThreadRows } from './crt-projection.js';
import { num } from './util.js';

// Перенос из inbox.js дословно: reply_count>0 для tab=threads + срез crt_tab.
// REQ-01 (UX-v11): в личной переписке остаётся только самый свежий подходящий тред — одна строка на ЛС.
function dmLatestOnlySql(tab, crtTab) {
  const fav = crtTab === 'favorites';
  const sub = `${tab === 'threads' ? ' AND COALESCE(t2.reply_count, 0) > 0' : ''}${crtTab === 'unreads' ? ' AND COALESCE(t2.unread_count, 0) > 0' : ''}${fav ? " AND (COALESCE(tr2.pinned, 0) = 1 OR EXISTS (SELECT 1 FROM channel_categories cat2, json_each(cat2.channel_ids_json) ch2 WHERE cat2.type = 'favorites' AND ch2.value = t2.channel_id))" : ''}`;
  const trJoin2 = fav ? ' LEFT JOIN triage_state tr2 ON tr2.thread_id = t2.id' : '';
  return ` AND NOT (EXISTS (SELECT 1 FROM channels dc WHERE dc.id = t.channel_id AND dc.type = 'D') AND t.id <> (SELECT t2.id FROM threads t2${trJoin2} WHERE t2.channel_id = t.channel_id${sub} ORDER BY t2.last_post_at DESC, t2.id DESC LIMIT 1))`;
}

export const threadsFilterSql = (tab, crtTab) => `${tab === 'threads' ? ' AND COALESCE(t.reply_count, 0) > 0' : ''}${crtTab === 'unreads' ? ' AND COALESCE(t.unread_count, 0) > 0' : ''}${crtTab === 'favorites' ? " AND (COALESCE(tr.pinned, 0) = 1 OR EXISTS (SELECT 1 FROM channel_categories cat, json_each(cat.channel_ids_json) ch WHERE cat.type = 'favorites' AND ch.value = t.channel_id))" : ''}${dmLatestOnlySql(tab, crtTab)}`;

const CRT_TABS = ['all', 'unreads', 'favorites'];

function hasCrtRows(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mm_crt_threads'").get())
    && Boolean(db.prepare('SELECT 1 FROM mm_crt_threads LIMIT 1').get());
}

// Три COUNT по локальным threads (reply_count>0) с учётом команды.
function countLocal(db, teamId) {
  const tj = teamThreadJoin(db, teamId, 't');
  const out = {};
  for (const crtTab of CRT_TABS) {
    const trJoin = crtTab === 'favorites' ? ' LEFT JOIN triage_state tr ON tr.thread_id = t.id' : '';
    const sql = `SELECT COUNT(*) AS c FROM threads t${tj.joinSql}${trJoin} WHERE 1 = 1${tj.whereSql}${threadsFilterSql('threads', crtTab)}`;
    out[crtTab] = num(db.prepare(sql).get(...tj.args)?.c);
  }
  return out;
}

// source='local' обходит mm_crt_threads (AD-002); иначе при непустом CRT — длина CRT-выборки по вкладке.
export function countThreadTabs(db, { teamId = '', source = '' } = {}) {
  if (source === 'local' || !hasCrtRows(db)) return countLocal(db, teamId);
  const out = {};
  for (const tab of CRT_TABS) out[tab] = queryCrtThreadRows(db, { tab, teamId }).length;
  return out;
}

// no-op для tab!=='threads' (tab=all_threads не получает tab_counts/unread_total).
export function withThreadTabCounts(db, page, { tab = 'threads', teamId = '', source = '' } = {}) {
  if (tab !== 'threads') return page;
  const counts = countThreadTabs(db, { teamId, source });
  return { ...page, tab_counts: { all: counts.all, unreads: counts.unreads, favorites: counts.favorites }, unread_total: counts.unreads };
}
