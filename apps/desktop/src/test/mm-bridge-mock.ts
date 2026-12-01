// Мок IPC-моста Core для UI-тестов: детерминированные данные, журнал вызовов.
import type {
  CoreEvent,
  ExplainResult,
  MmBridge,
  MuteRule,
  NotificationItem,
  Passport,
  ReplayResult,
  RequestOptions,
  SearchHit,
  ThreadMessage,
  ThreadSummary,
  UiSettings,
} from '../api';

export interface MockCall {
  path: string;
  method: string;
  body: Record<string, unknown> | null;
}

const INITIAL_APPEARANCE: {
  schema_version: number;
  theme: string;
  appearance: {
    sidebar_mode: string;
    feed_style: string;
    density: string;
    bubble_radius: string;
    bubble_tails: boolean;
    contrast: string;
    overrides: Record<string, string>;
  };
} = {
  schema_version: 2,
  theme: 'mattermost-denim',
  appearance: {
    sidebar_mode: 'compact',
    feed_style: 'bubbles',
    density: 'cozy',
    bubble_radius: 'soft',
    bubble_tails: false,
    contrast: 'normal',
    overrides: {},
  },
};

export interface MockState {
  threads: ThreadSummary[];
  messages: ThreadMessage[];
  passport: Passport;
  hits: SearchHit[];
  rules: MuteRule[];
  explain: ExplainResult;
  replay: ReplayResult;
  notifications: NotificationItem[];
  uiSettings: UiSettings;
  uiAppearanceV2: typeof INITIAL_APPEARANCE;
  me: { id: string; username: string; display_name: string };
}

const BASE_TS = Date.UTC(2025, 0, 15, 10, 0, 0);

export function createInitialState(): MockState {
  return {
    threads: [
      { id: 't1', title: 'Релиз SDK 2.0', channel_name: 'sdk-dev', is_dm: false, unread: 4, status: 'needs_reply' },
      { id: 't2', title: 'Анна Петрова', resolved_display_name: 'Анна Петрова', is_dm: true, unread: 1, status: 'active', last_is_me: true },
    ],
    messages: [
      { id: 'm1', author: 'Иван', text: 'Сборка упала', ts: BASE_TS, user_id: 'u-ivan', is_me: false },
      { id: 'm2', author: 'Иван', text: 'Логи тут', ts: BASE_TS + 15000, user_id: 'u-ivan', is_me: false },
      { id: 'm3', author: 'Иван', text: 'Откатил коммит', ts: BASE_TS + 30000, user_id: 'u-ivan', is_me: false },
      { id: 'm4', author: 'Иван', text: 'Проверьте стенд', ts: BASE_TS + 45000, user_id: 'u-ivan', is_me: false },
      { id: 'm5', author: 'Анна', text: 'Стенд свободен, запускаю', ts: BASE_TS + 600000, user_id: 'u-me', is_me: true },
    ],
    passport: {
      thread_id: 't1',
      title: 'Релиз SDK 2.0',
      title_locked: 0,
      title_source: 'auto',
      gist: 'Обсуждают сроки релиза SDK 2.0',
      pains: ['Нет стенда', 'Flaky тесты'],
      status: 'needs_reply',
      channel_name: 'sdk-dev',
      is_dm: false,
      enriched_at: null,
    },
    hits: [
      { thread_id: 't1', thread_title: 'Релиз SDK 2.0', message_id: 'h1', snippet: 'релиз завтра', ts: BASE_TS },
      { thread_id: 't1', thread_title: 'Релиз SDK 2.0', message_id: 'h2', snippet: 'релиз блокирован стендом', ts: BASE_TS + 1000 },
      { thread_id: 't2', thread_title: 'Анна Петрова', message_id: 'h3', snippet: 'релиз переносим?', ts: BASE_TS + 2000 },
    ],
    rules: [],
    explain: {
      thread_id: 't1',
      decision: 'muted',
      reason: 'Сработало правило канала sdk-dev',
      audit_id: 'audit-1',
      trace: [
        { step: 'scope:channel', scope: 'channel', matched: true, detail: 'sdk-dev' },
        { step: 'unmute_override', matched: false, detail: 'нет @упоминаний' },
      ],
    },
    replay: {
      dry_run: true,
      affected: 7,
      muted: 5,
      restored: 2,
      samples: [{ thread_id: 't1', title: 'Релиз SDK 2.0', decision: 'muted' }],
    },
    notifications: [],
    uiSettings: { theme: 'mattermost' },
    uiAppearanceV2: { ...INITIAL_APPEARANCE },
    me: { id: 'u-me', username: 'apvolkov', display_name: 'Александр Волков' },
  };
}

function routeThread(call: MockCall, state: MockState): unknown {
  const match = /^\/threads\/([^/?]+)(\/[a-z/]+)?/.exec(call.path);
  const suffix = match?.[2] ?? '';
  if (suffix === '/passport/enrich') {
    state.passport = {
      ...state.passport,
      gist: 'LLM: релиз сдвинут на пятницу',
      pains: [...state.passport.pains, 'Нет владельца релиза'],
      enriched_at: '2025-01-15T10:05:00Z',
    };
    return state.passport;
  }
  if (suffix === '/passport' && call.method === 'PATCH') {
    state.passport = { ...state.passport, ...(call.body ?? {}) } as Passport;
    return state.passport;
  }
  if (suffix === '/passport') return state.passport;
  if (suffix === '/explain') return state.explain;
  if (suffix === '/triage') return { ok: true, action: call.body?.action ?? 'done' };
  return {
    id: match?.[1] ?? 't1',
    messages: state.messages,
    passport: state.passport,
    last_is_me: match?.[1] === 't2',
    me_user_id: state.me.id,
  };
}

function routeMute(call: MockCall, state: MockState): unknown {
  if (call.path.startsWith('/mute-rules/replay')) return state.replay;
  if (call.path.startsWith('/mute-rules/undo/')) {
    state.rules = [];
    return { ok: true, restored: 1, audit_id: call.path.split('/').pop() };
  }
  if (call.method === 'POST') {
    const rule = { id: 'r1', ...(call.body ?? {}) } as MuteRule;
    state.rules = [...state.rules, rule];
    return { rule, audit_id: 'audit-1' };
  }
  return { rules: state.rules };
}

function routeUiSettings(call: MockCall, state: MockState): unknown {
  const url = new URL(`http://localhost${call.path.startsWith('/') ? call.path : `/${call.path}`}`);
  const body = (call.body ?? {}) as Record<string, unknown>;
  const isV2 = url.searchParams.get('schema') === '2' || body.schema_version === 2 || Object.hasOwn(body, 'appearance');
  if (call.method === 'PATCH') {
    if (isV2) {
      const next = (body.settings && typeof body.settings === 'object' ? body.settings : body) as Record<string, unknown>;
      if (next.theme !== undefined && typeof next.theme === 'string') {
        state.uiAppearanceV2 = { ...state.uiAppearanceV2, theme: next.theme };
      }
      if (next.appearance && typeof next.appearance === 'object') {
        state.uiAppearanceV2 = {
          ...state.uiAppearanceV2,
          appearance: { ...state.uiAppearanceV2.appearance, ...(next.appearance as Record<string, unknown>) },
        };
      }
      return { settings: state.uiAppearanceV2, capabilities: { schema: 2, overrides: true, presets: [] }, rev: 1 };
    }
    const nextTheme = body.theme;
    const validThemes = new Set(['mattermost', 'sber', 'mattermost-denim', 'mattermost-quartz', 'mattermost-onyx', 'sber-corporate', 'telegram-classic']);
    if (nextTheme !== undefined && (typeof nextTheme !== 'string' || !validThemes.has(nextTheme))) {
      throw new Error(`INVALID_THEME: ${String(nextTheme)}`);
    }
    if (typeof nextTheme === 'string' && validThemes.has(nextTheme)) {
      state.uiSettings = { theme: nextTheme as typeof state.uiSettings.theme };
    }
    return { settings: state.uiSettings };
  }
  if (isV2) {
    return { settings: state.uiAppearanceV2, capabilities: { schema: 2, overrides: true, presets: [] }, rev: 1 };
  }
  return { settings: state.uiSettings };
}

function route(call: MockCall, state: MockState): unknown {
  if (call.path.startsWith('/health')) return { ok: true, port: 8787, data_dir: '/tmp/mostiq-test' };
  if (call.path.startsWith('/mm/session')) return { mm_url: 'https://mm.example.test', has_session: true, status: 'connected' };
  if (call.path.startsWith('/me')) return state.me;
  if (call.path.startsWith('/inbox')) return { threads: state.threads };
  if (call.path.startsWith('/search/visited')) return { ok: true, visited: [] };
  if (call.path.startsWith('/search')) return { hits: state.hits, llm_fast_mode: call.path.includes('llm=1'), llm_latency_ms: call.path.includes('llm=1') ? 42 : 3 };
  if (call.path.startsWith('/notifications')) return { notifications: state.notifications };
  if (call.path.startsWith('/settings/llm/test')) return { ok: true, status: 200 };
  if (call.path.startsWith('/settings/llm')) return { base_url: 'https://litellm.eye.salute.ru/v1', model: 'gpt-4o-mini', has_token: false, reasoning_effort: 'minimal', search_reasoning_effort: null };
  if (call.path.startsWith('/settings/notifications')) return { settings: { default_silent: true, mention_override: true, mention_sound_enabled: true } };
  if (call.path.startsWith('/settings/ui/workspace')) {
    const ws = ((state as unknown as { workspace?: Record<string, unknown> }).workspace ??= { left_width: 260, right_width: 340, right_panel_open: true, active_right_tab: 'passport', rev: 0 });
    if (call.method === 'PATCH') {
      const next = { ...ws, ...(call.body ?? {}) };
      next.rev = Number(ws.rev ?? 0) + 1;
      (state as unknown as { workspace?: Record<string, unknown> }).workspace = next;
      return { settings: { left_width: next.left_width, right_width: next.right_width, right_panel_open: next.right_panel_open, active_right_tab: next.active_right_tab }, rev: next.rev };
    }
    return { settings: { left_width: ws.left_width, right_width: ws.right_width, right_panel_open: ws.right_panel_open, active_right_tab: ws.active_right_tab }, rev: ws.rev };
  }
  if (call.path.startsWith('/settings/ui')) return routeUiSettings(call, state);
  if (call.path.startsWith('/channels/') && call.path.endsWith('/threads')) {
    return { items: state.threads };
  }
  if (call.path === '/channels') {
    return {
      channels: [{ id: 'ch-1', type: 'O', name: 'sdk-dev', display_name: 'sdk-dev', notify_enabled: 1, sound_enabled: 0, is_alert: 0, threads_count: state.threads.length, unread_count: 1 }],
      categories: [{ id: 'cat-1', team_id: 'tm-1', display_name: 'Каналы команды', type: 'custom', sort_order: 0, collapsed: false, channel_ids: ['ch-1'] }],
      categories_source: 'mm_categories',
    };
  }
  if (call.path.startsWith('/channels/')) return { ok: true, channel: call.body ?? {} };
  if (call.path.startsWith('/mute-rules')) return routeMute(call, state);
  if (call.path.startsWith('/threads/')) return routeThread(call, state);
  throw new Error(`Неизвестный путь мок-Core: ${call.path}`);
}

export function installMockBridge() {
  const state = createInitialState();
  const calls: MockCall[] = [];
  const listeners: ((event: CoreEvent) => void)[] = [];

  const bridge: MmBridge = {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      const call: MockCall = {
        path,
        method: init?.method ?? 'GET',
        body: (init?.body ?? null) as Record<string, unknown> | null,
      };
      calls.push(call);
      return route(call, state) as T;
    },
    async status() {
      return { state: 'ready', port: 8787, pid: 4242, dataDir: '/tmp/mostiq-test', restarts: 0 };
    },
    onEvent(callback) {
      listeners.push(callback);
      return () => {
        const index = listeners.indexOf(callback);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
    async toast() {},
  };

  window.mmApi = bridge;
  return {
    calls,
    state,
    emit: (event: CoreEvent) => listeners.forEach((listener) => listener(event)),
  };
}
