// Транспорт к локальному Core: только loopback, только через IPC-мост или dev-proxy.
export type TabKey = 'needs_reply' | 'mentions' | 'active' | 'pinned' | 'muted';

export const TABS: { key: TabKey; label: string }[] = [
  { key: 'needs_reply', label: 'Нужен ответ' },
  { key: 'mentions', label: '@Упоминания' },
  { key: 'active', label: 'Активные' },
  { key: 'pinned', label: 'Закреплённые' },
  { key: 'muted', label: 'Замьюченные' },
];

export interface RequestOptions {
  method?: string;
  body?: unknown;
}

export interface CoreStatus {
  state: 'starting' | 'ready' | 'stopped' | 'error';
  port: number;
  pid: number | null;
  dataDir: string;
  restarts: number;
}

export interface CoreEvent {
  type: string;
  thread_id?: string;
  title?: string;
  body?: string;
  priority?: 'low' | 'normal' | 'high';
}

export interface MmBridge {
  request<T>(path: string, init?: RequestOptions): Promise<T>;
  status(): Promise<CoreStatus>;
  onEvent(callback: (event: CoreEvent) => void): () => void;
  toast?(payload: { title: string; body: string }): Promise<void> | void;
}

export interface ThreadSummary {
  id: string;
  title: string;
  channel_name?: string | null;
  resolved_display_name?: string | null;
  is_dm?: boolean;
  unread?: number;
  status?: string;
  pinned?: boolean;
  muted?: boolean;
  preview?: string;
  last_ts?: number;
  last_is_me?: boolean;
}

export interface ThreadMessage {
  id: string;
  author: string;
  text: string;
  ts: number;
  user_id?: string;
  is_me?: boolean;
  seq?: number;
}

export interface Passport {
  thread_id: string;
  title: string;
  title_locked: number | boolean;
  title_source: 'manual' | 'auto' | 'llm';
  gist: string;
  pains: string[];
  status: string;
  channel_name?: string | null;
  resolved_display_name?: string | null;
  is_dm?: boolean;
  enriched_at?: string | null;
}

export interface ThreadDetail {
  id: string;
  messages: ThreadMessage[];
  passport: Passport | null;
  total_posts?: number;
  has_more_before?: boolean;
  oldest_seq?: number | null;
}

export interface SearchHit {
  thread_id: string;
  thread_title: string;
  message_id: string;
  snippet: string;
  ts: number;
  author?: string;
}

export type MuteScope = 'thread' | 'channel' | 'user' | 'keyword';

export interface MuteRule {
  id: string;
  scope: MuteScope;
  target: string;
  unmute_override: boolean;
  reason?: string;
  audit_id?: string;
}

export interface DecisionTraceStep {
  step: string;
  rule_id?: string | null;
  scope?: string;
  matched?: boolean;
  detail?: string;
}

export interface ExplainResult {
  thread_id: string;
  decision: string;
  reason: string;
  audit_id?: string | null;
  trace: DecisionTraceStep[];
}

export interface ReplayResult {
  dry_run: boolean;
  affected: number;
  muted: number;
  restored: number;
  samples: { thread_id: string; title: string; decision: string }[];
}

export interface NotificationItem {
  id: string;
  thread_id: string;
  title: string;
  body: string;
  priority: 'low' | 'normal' | 'high';
}

declare global {
  interface Window {
    mmApi?: MmBridge;
  }
}

async function httpRequest<T>(path: string, init?: RequestOptions): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body != null ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body != null ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) throw new Error(`Core ${res.status}: ${await res.text()}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

// Fallback для браузерного dev-режима: токен подставляет vite-proxy, не рендерер.
function httpBridge(): MmBridge {
  return {
    request: httpRequest,
    async status() {
      const health = await httpRequest<{ ok?: boolean; port?: number; data_dir?: string }>('/health');
      return {
        state: health?.ok ? 'ready' : 'error',
        port: Number(health?.port ?? 0),
        pid: null,
        dataDir: String(health?.data_dir ?? ''),
        restarts: 0,
      };
    },
    onEvent(callback) {
      if (typeof EventSource === 'undefined') return () => {};
      const source = new EventSource('/api/v1/events/stream');
      source.onmessage = (event) => {
        try {
          callback(JSON.parse(event.data) as CoreEvent);
        } catch {
          // битое событие игнорируем
        }
      };
      return () => source.close();
    },
  };
}

export function getBridge(): MmBridge {
  if (typeof window !== 'undefined' && window.mmApi) return window.mmApi;
  return httpBridge();
}

function req<T>(path: string, init?: RequestOptions): Promise<T> {
  return getBridge().request<T>(path, init);
}

function pickList<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const record = (payload ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as T[];
  }
  return [];
}

function unwrap<T>(payload: unknown, key: string): T {
  const record = (payload ?? {}) as Record<string, unknown>;
  if (record[key] && typeof record[key] === 'object') return record[key] as T;
  return payload as T;
}

const enc = encodeURIComponent;

export const api = {
  health: () => req<{ ok: boolean }>('/health'),
  status: () => getBridge().status(),
  async inbox(tab: TabKey) {
    const raw = await req<unknown>(`/inbox?tab=${enc(tab)}`);
    const list = pickList<Record<string, unknown>>(raw, ['threads', 'items', 'inbox']).map((r) => ({
      id: String(r.id || r.thread_id || ''),
      title: String(r.title || r.thread_id || 'Без названия'),
      channel_name: r.channel_name ? String(r.channel_name) : null,
      resolved_display_name: r.resolved_display_name ? String(r.resolved_display_name) : null,
      is_dm: r.channel_type === 'D' || Boolean(r.is_dm),
      triage_status: String(r.triage_status || r.status || 'needs_reply'),
      unread_count: Number(r.unread_count || r.reply_count || 0),
      pinned: Boolean(r.pinned),
      muted: Boolean(r.muted || r.hidden),
      preview: r.preview ? String(r.preview) : undefined,
      last_ts: Number(r.last_ts || r.last_post_at || 0),
      last_is_me: Boolean(r.last_is_me),
      mentions_count: Number(r.mentions_count || 0),
    }));
    const hasCustomTabs = list.some((r) => r.muted || r.pinned || (r.preview || '').includes('@'));
    const filtered = !hasCustomTabs ? list : list.filter((r) => {
      if (tab === 'muted') return r.muted;
      if (r.muted) return false;
      if (tab === 'pinned') return r.pinned || r.triage_status === 'pinned';
      if (tab === 'mentions') return r.triage_status === 'mention' || r.mentions_count > 0 || (r.preview || '').includes('@');
      if (tab === 'needs_reply') return r.triage_status === 'needs_reply' || r.triage_status === 'new' || r.triage_status === 'inbox';
      return true;
    });
    return { threads: (filtered.length || tab === 'muted') ? filtered : list };
  },
  async thread(id: string, opts?: { limit?: number; beforeSeq?: number | null }): Promise<ThreadDetail> {
    const params = new URLSearchParams();
    if (opts?.limit != null) params.set('limit', String(opts.limit));
    if (opts?.beforeSeq != null) params.set('before_seq', String(opts.beforeSeq));
    const qs = params.toString();
    const raw = await req<unknown>(`/threads/${enc(id)}${qs ? `?${qs}` : ''}`);
    const record = (raw ?? {}) as Record<string, unknown>;
    const direct = pickList<ThreadMessage>(raw, ['messages']);
    let messages = direct;
    if (!messages.length && Array.isArray(record.items)) {
      const flat: ThreadMessage[] = [];
      for (const item of record.items as Array<Record<string, unknown>>) {
        if (item.type === 'post' && item.post) {
          const p = item.post as Record<string, unknown>;
          flat.push({
            id: String(p.id),
            user_id: p.user_id ? String(p.user_id) : undefined,
            is_me: Boolean(p.is_me),
            seq: p.seq != null ? Number(p.seq) : undefined,
            author: String(p.author || p.author_name || p.user_id || 'Участник'),
            text: String(p.text || p.message || ''),
            ts: Number(p.ts || p.create_at || 0),
          });
        } else if (Array.isArray(item.posts)) {
          for (const p of item.posts as Array<Record<string, unknown>>) {
            flat.push({
              id: String(p.id),
              user_id: p.user_id ? String(p.user_id) : undefined,
              is_me: Boolean(p.is_me),
              seq: p.seq != null ? Number(p.seq) : undefined,
              author: String(p.author || p.author_name || p.user_id || 'Участник'),
              text: String(p.text || p.message || ''),
              ts: Number(p.ts || p.create_at || 0),
            });
          }
        }
      }
      messages = flat;
    }
    const rawPassport = (record.passport as Record<string, unknown>) ?? null;
    const ch = (record.channel as Record<string, unknown>) ?? null;
    const passport = rawPassport ? {
      ...(rawPassport as unknown as Passport),
      pains: Array.isArray(rawPassport.pains) ? rawPassport.pains as string[] : (Array.isArray(rawPassport.pain_points) ? rawPassport.pain_points as string[] : []),
      channel_name: (rawPassport.channel_name as string) || (ch?.name as string) || undefined,
      resolved_display_name: (rawPassport.resolved_display_name as string) || (ch?.resolved_display_name as string) || undefined,
      is_dm: Boolean(rawPassport.is_dm || ch?.type === 'D'),
    } : null;
    return {
      id,
      messages,
      passport,
      total_posts: record.posts_count != null ? Number(record.posts_count) : messages.length,
      has_more_before: Boolean(record.has_more_before),
      oldest_seq: record.oldest_seq != null ? Number(record.oldest_seq) : null,
    };
  },
  async search(query: string) {
    const raw = await req<unknown>(`/search?q=${enc(query)}`);
    const direct = pickList<SearchHit>(raw, ['hits', 'results', 'items']);
    if (direct.length) return { hits: direct };
    const record = (raw ?? {}) as Record<string, unknown>;
    const hits: SearchHit[] = [];
    if (Array.isArray(record.groups)) {
      for (const g of record.groups as Array<Record<string, unknown>>) {
        const ms = Array.isArray(g.matches) ? g.matches as Array<Record<string, unknown>> : [];
        for (const m of ms) {
          hits.push({
            thread_id: String(g.thread_id || ''),
            thread_title: String(g.title || g.thread_id || ''),
            message_id: String(m.post_id || m.id || hits.length),
            snippet: String(m.message || m.snippet || ''),
            ts: Number(m.create_at || 0),
            author: String(m.user_id || ''),
          });
        }
      }
    }
    return { hits };
  },
  async passport(id: string) {
    const p = unwrap<Record<string, unknown>>(await req<unknown>(`/threads/${enc(id)}/passport`), 'passport');
    return {
      ...(p as unknown as Passport),
      pains: Array.isArray(p?.pains) ? p.pains as string[] : (Array.isArray(p?.pain_points) ? p.pain_points as string[] : []),
    };
  },
  async savePassport(id: string, patch: Partial<Passport>) {
    const raw = await req<unknown>(`/threads/${enc(id)}/passport`, { method: 'PATCH', body: patch });
    return unwrap<Passport>(raw, 'passport');
  },
  async enrich(id: string) {
    const raw = await req<unknown>(`/threads/${enc(id)}/passport/enrich`, { method: 'POST', body: {} });
    return unwrap<Passport>(raw, 'passport');
  },
  triage(id: string, action: string) {
    return req<{ ok: boolean }>(`/threads/${enc(id)}/triage`, { method: 'POST', body: { action } });
  },
  async explain(id: string) {
    const raw = await req<ExplainResult>(`/threads/${enc(id)}/explain`);
    return { ...raw, trace: Array.isArray(raw?.trace) ? raw.trace : [] };
  },
  async muteRules() {
    const raw = await req<unknown>('/mute-rules');
    return { rules: pickList<MuteRule>(raw, ['rules', 'items']) };
  },
  createMuteRule(rule: Omit<MuteRule, 'id'>) {
    return req<{ rule: MuteRule; audit_id: string }>('/mute-rules', { method: 'POST', body: rule });
  },
  undo(auditId: string) {
    return req<{ ok: boolean }>(`/mute-rules/undo/${enc(auditId)}`, { method: 'POST', body: {} });
  },
  async replay(payload: { scope?: MuteScope; target?: string } = {}) {
    const raw = await req<ReplayResult>('/mute-rules/replay', {
      method: 'POST',
      body: { dry_run: true, ...payload },
    });
    return {
      dry_run: true,
      affected: Number(raw?.affected ?? 0),
      muted: Number(raw?.muted ?? 0),
      restored: Number(raw?.restored ?? 0),
      samples: Array.isArray(raw?.samples) ? raw.samples : [],
    };
  },
  async notifications() {
    const raw = await req<unknown>('/notifications');
    return { notifications: pickList<NotificationItem>(raw, ['notifications', 'items']) };
  },
  notificationAction(id: string, action: string) {
    return req<{ ok: boolean }>(`/notifications/${enc(id)}/action`, { method: 'POST', body: { action } });
  },
};
