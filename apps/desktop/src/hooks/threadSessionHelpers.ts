import { normalizePinnedFields } from '../api/pinTypes';
import type { ExtendedPassport, ThreadMessage, ThreadSummary } from '../api';
import { normalizeThreadIdentity } from '../api/threadIdentity';
import { resolveUnreadCount } from '../lib/unreadCount';

export type NavMode = 'feed' | 'inbox' | 'channels' | 'search';
export type ThreadsViewMode = 'crt' | 'all_threads';

export interface CrtMeta {
  source: string | null;
  staleOrEmpty: boolean;
  fallbackLocal: boolean;
  total: number | null;
  hasMore: boolean;
  nextCursor: string | null;
  /** Число тредов с непрочитанными ответами (unread_total или tab_counts.unreads). */
  unreadTotal: number | null;
}

export const EMPTY_CRT: CrtMeta = {
  source: null,
  staleOrEmpty: false,
  fallbackLocal: false,
  total: null,
  hasMore: false,
  nextCursor: null,
  unreadTotal: null,
};

export interface ThreadsPathArgs {
  mode: ThreadsViewMode;
  crtTab?: 'all' | 'unreads' | 'favorites';
  teamId?: string | null;
  cursor?: string | null;
  offset?: number;
  limit?: number;
}

/** REQ-08/AD-002: UI всегда просит tab=threads; режим all_threads → source=local (обход CRT).
 *  UX-v19 REQ-06: crt_tab (Все/Непрочитанные/Избранные) работает в ОБОИХ режимах: source=local&crt_tab=… */
export function buildThreadsInboxPath({ mode, crtTab = 'all', teamId, cursor, offset, limit }: ThreadsPathArgs): string {
  const q = new URLSearchParams({ tab: 'threads' });
  if (mode === 'all_threads') q.set('source', 'local');
  if (teamId) q.set('team_id', teamId);
  if (crtTab !== 'all') q.set('crt_tab', crtTab);
  if (mode === 'crt' && cursor) q.set('cursor', cursor);
  else if (offset != null) q.set('offset', String(offset));
  if (limit != null) q.set('limit', String(limit));
  return `/inbox?${q.toString()}`;
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function parseUnreadTotal(rec: Record<string, unknown>): number | null {
  const counts = rec.tab_counts && typeof rec.tab_counts === 'object' ? (rec.tab_counts as Record<string, unknown>) : {};
  return finiteNumber(rec.unread_total) ?? finiteNumber(counts.unreads);
}

export function mergePassport(baseP: ExtendedPassport | null, data: ExtendedPassport | null): ExtendedPassport | null {
  if (!data) return baseP;
  return {
    ...baseP,
    ...data,
    channel_name: data.channel_name ?? baseP?.channel_name,
    resolved_display_name: data.resolved_display_name ?? baseP?.resolved_display_name,
    is_dm: data.is_dm ?? baseP?.is_dm,
    pains: data.pains?.length ? data.pains : (baseP?.pains ?? []),
  };
}

export function mergeMessagesUnique(a: ThreadMessage[], b: ThreadMessage[]): ThreadMessage[] {
  const seen = new Set<string>(), out: ThreadMessage[] = [];
  for (const m of [...a, ...b]) {
    if (!m?.id || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push(m);
  }
  return out;
}

export function parseThreadsPage(raw: unknown, mode: ThreadsViewMode): { threads: ThreadSummary[]; meta: CrtMeta } {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rows = (Array.isArray(raw) ? raw : Array.isArray(rec.threads) ? rec.threads : Array.isArray(rec.items) ? rec.items : Array.isArray(rec.inbox) ? rec.inbox : []) as Record<string, unknown>[];
  const threads: ThreadSummary[] = rows.map((v) => ({
    ...normalizePinnedFields(v), ...normalizeThreadIdentity(v),
    id: String(v.id ?? v.thread_id ?? ''), title: String(v.title ?? v.thread_id ?? 'Без названия'),
    channel_id: v.channel_id ? String(v.channel_id) : null, channel_name: v.channel_name ? String(v.channel_name) : null,
    resolved_display_name: v.resolved_display_name ? String(v.resolved_display_name) : null, is_dm: v.channel_type === 'D' || Boolean(v.is_dm),
    status: v.status ? String(v.status) : undefined, triage_status: String(v.triage_status ?? v.status ?? 'needs_reply'),
    unread: resolveUnreadCount(v), unread_count: resolveUnreadCount(v),
    reply_count: v.reply_count == null ? undefined : Number(v.reply_count),
    notify_enabled: v.notify_enabled == null ? undefined : Number(v.notify_enabled),
    sound_enabled: v.sound_enabled == null ? undefined : Number(v.sound_enabled),
    is_alert: v.is_alert == null ? undefined : Number(v.is_alert),
    pinned: Boolean(v.pinned), muted: Boolean(v.muted ?? v.hidden), first_preview: v.first_preview ? String(v.first_preview) : null,
    preview: v.preview ? String(v.preview) : undefined, last_ts: Number(v.last_ts ?? v.last_post_at ?? 0), last_post_at: Number(v.last_post_at ?? v.last_ts ?? 0),
    last_reply_at: v.last_reply_at == null ? undefined : Number(v.last_reply_at),
    last_is_me: Boolean(v.last_is_me), focus_post_id: v.focus_post_id ? String(v.focus_post_id) : (v.target_message_id ? String(v.target_message_id) : null),
    target_message_id: v.target_message_id ? String(v.target_message_id) : (v.focus_post_id ? String(v.focus_post_id) : null),
    mentions_count: Number(v.mentions_count ?? 0), needs_reply: v.needs_reply == null ? undefined : Boolean(v.needs_reply),
    needs_reply_code: v.needs_reply_code ? String(v.needs_reply_code) : null, needs_reply_reason: v.needs_reply_reason ? String(v.needs_reply_reason) : null,
  }));
  return {
    threads,
    meta: {
      source: typeof rec.crt_source === 'string' ? rec.crt_source : (mode === 'all_threads' ? 'all_threads' : null),
      staleOrEmpty: Boolean(rec.stale_or_empty), fallbackLocal: Boolean(rec.crt_fallback_local),
      total: finiteNumber(rec.total), unreadTotal: parseUnreadTotal(rec),
      hasMore: Boolean(rec.has_more), nextCursor: typeof rec.next_cursor === 'string' && rec.next_cursor ? rec.next_cursor : null,
    },
  };
}

export function formatCrtStatus(mode: ThreadsViewMode, meta: CrtMeta): string {
  if (mode === 'all_threads') return 'Режим: Все локальные треды (не MM CRT)';
  if (meta.source === 'local') return 'Режим: Все локальные треды (не MM CRT)';
  if (meta.staleOrEmpty || meta.source === 'uninitialized') return 'MM CRT: не синхронизирован';
  if (meta.fallbackLocal || meta.source === 'local_fallback') return 'MM CRT: локальный fallback';
  if (meta.source === 'mm_crt' || meta.source === 'mm_crt_threads') return 'MM CRT: синхронизирован';
  return 'MM CRT';
}

export const PIN_REFRESH_SSE_EVENTS = ['pins.changed'] as const;
export function isPinChangedEvent(eventType: string): boolean { return PIN_REFRESH_SSE_EVENTS.some((type) => type === eventType); }
