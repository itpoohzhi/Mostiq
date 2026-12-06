// Мок IPC-моста Core для UI-тестов: детерминированные данные, журнал вызовов.
import type {
  CoreEvent, ExplainResult, LlmModelInfo, LlmTokenSource, MmBridge,
  MmConfirmSendPayload, MmConfirmSendResult, MmSendPrepareResult,
  MuteRule, NotificationItem, Passport, ReasoningMode, ReplayResult,
  RequestOptions, SearchHit, ThreadMessage, ThreadSummary, UiSettings, WorkspaceSettings,
} from '../api';

export interface MockCall { path: string; method: string; body: Record<string, unknown> | null; }

export interface MockLlmSettings {
  base_url: string; model: string; has_token: boolean; token_source: LlmTokenSource;
  reasoning_effort: ReasoningMode; search_reasoning_effort: ReasoningMode | null;
  passport_summary_posts: number; auto_enrich_enabled: boolean;
  auto_enrich_interval_min: number; search_assist_enabled: boolean;
}

const INITIAL_APPEARANCE = {
  schema_version: 2, theme: 'mattermost-denim',
  appearance: {
    sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy',
    bubble_radius: 'soft', bubble_tails: false, contrast: 'normal',
    overrides: {} as Record<string, string>,
  },
};

export interface MockState {
  threads: ThreadSummary[]; messages: ThreadMessage[]; passport: Passport;
  hits: SearchHit[]; rules: MuteRule[]; explain: ExplainResult; replay: ReplayResult;
  notifications: NotificationItem[]; uiSettings: UiSettings;
  uiAppearanceV2: typeof INITIAL_APPEARANCE;
  workspace: WorkspaceSettings & { rev: number };
  llmAvailable: boolean; llmStatusReason: string | null;
  llmModels: LlmModelInfo[]; llmSettings: MockLlmSettings;
  me: { id: string; username: string; display_name: string };
}

const BASE_TS = Date.UTC(2025, 0, 15, 10, 0, 0);
const DEFAULT_LLM_URL = 'https://foundation-models.api.cloud.ru/v1';
const DEFAULT_LLM_MODEL = 'GigaChat/GigaChat-4-708B-A41';
const VALID_THEMES = new Set(['mattermost', 'sber', 'mattermost-denim', 'mattermost-quartz', 'mattermost-onyx', 'sber-corporate', 'telegram-classic']);

function initialMessages(): ThreadMessage[] {
  return [
    { id: 'm1', author: 'Иван', text: 'Сборка упала', ts: BASE_TS, user_id: 'u-ivan', is_me: false },
    { id: 'm2', author: 'Иван', text: 'Логи тут', ts: BASE_TS + 15000, user_id: 'u-ivan', is_me: false },
    { id: 'm3', author: 'Иван', text: 'Откатил коммит', ts: BASE_TS + 30000, user_id: 'u-ivan', is_me: false },
    { id: 'm4', author: 'Иван', text: 'Проверьте стенд', ts: BASE_TS + 45000, user_id: 'u-ivan', is_me: false },
    { id: 'm5', author: 'Анна', text: 'Стенд свободен, запускаю', ts: BASE_TS + 600000, user_id: 'u-me', is_me: true },
  ];
}

function initialPassport(): Passport {
  return {
    thread_id: 't1', title: 'Релиз SDK 2.0', title_locked: 0, title_source: 'auto',
    overview: 'Общий контекст выпуска SDK 2.0', gist: 'Обсуждают сроки релиза SDK 2.0',
    summary_posts_limit: 20, summary_window_posts: 20,
    pains: ['Нет стенда', 'Flaky тесты'], status: 'needs_reply',
    channel_name: 'sdk-dev', is_dm: false, enriched_at: null,
  };
}

export function createInitialState(): MockState {
  return {
    threads: [
      { id: 't1', title: 'Релиз SDK 2.0', channel_id: 'ch-1', channel_name: 'sdk-dev', first_preview: 'Сборка упала', notify_enabled: 1, sound_enabled: 0, is_dm: false, unread: 4, status: 'needs_reply' },
      { id: 't2', title: 'Анна Петрова', resolved_display_name: 'Анна Петрова', is_dm: true, unread: 1, status: 'active', last_is_me: true },
    ],
    messages: initialMessages(),
    passport: initialPassport(),
    hits: [
      { thread_id: 't1', thread_title: 'Релиз SDK 2.0', message_id: 'h1', snippet: 'релиз завтра', ts: BASE_TS },
      { thread_id: 't1', thread_title: 'Релиз SDK 2.0', message_id: 'h2', snippet: 'релиз блокирован стендом', ts: BASE_TS + 1000 },
      { thread_id: 't2', thread_title: 'Анна Петрова', message_id: 'h3', snippet: 'релиз переносим?', ts: BASE_TS + 2000 },
    ],
    rules: [],
    explain: {
      thread_id: 't1', decision: 'muted', reason: 'Сработало правило канала sdk-dev', audit_id: 'audit-1',
      trace: [
        { step: 'scope:channel', scope: 'channel', matched: true, detail: 'sdk-dev' },
        { step: 'unmute_override', matched: false, detail: 'нет @упоминаний' },
      ],
    },
    replay: { dry_run: true, affected: 7, muted: 5, restored: 2, samples: [{ thread_id: 't1', title: 'Релиз SDK 2.0', decision: 'muted' }] },
    notifications: [],
    uiSettings: { theme: 'mattermost' },
    uiAppearanceV2: { ...INITIAL_APPEARANCE, appearance: { ...INITIAL_APPEARANCE.appearance, overrides: {} } },
    workspace: { left_width: 260, right_width: 340, right_panel_open: true, active_right_tab: 'passport', rev: 0 },
    llmAvailable: true, llmStatusReason: null,
    llmModels: [{ id: DEFAULT_LLM_MODEL }, { id: 'qwen-32b' }],
    llmSettings: {
      base_url: DEFAULT_LLM_URL, model: DEFAULT_LLM_MODEL, has_token: true, token_source: 'saved',
      reasoning_effort: 'off', search_reasoning_effort: null, passport_summary_posts: 20,
      auto_enrich_enabled: false, auto_enrich_interval_min: 15, search_assist_enabled: true,
    },
    me: { id: 'u-me', username: 'apvolkov', display_name: 'Александр Волков' },
  };
}

function clampWindow(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.min(50, Math.max(20, Math.round(n))) : fallback;
}

function buildPrepareMmSend(body: Record<string, unknown> | null, state: MockState): MmSendPrepareResult {
  const threadId = String(body?.thread_id ?? 't1');
  const text = String(body?.text ?? '');
  const thread = state.threads.find((t) => t.id === threadId);
  const channelName = thread?.channel_name ?? 'sdk-dev';
  return {
    confirm_token: 'tok-mock-1', thread_id: threadId, channel_id: thread?.channel_id ?? 'ch-1',
    root_id: threadId, channel_name: channelName,
    recipient_label: thread?.is_dm ? (thread.resolved_display_name ?? thread.title) : `#${channelName}`,
    text_preview: text.slice(0, 120), text_sha256: 'mock-sha256', expires_at: BASE_TS + 120_000,
  };
}

function routeThread(call: MockCall, state: MockState): unknown {
  const match = /^\/threads\/([^/?]+)(\/[a-z/]+)?/.exec(call.path);
  const suffix = match?.[2] ?? '';
  if (suffix === '/passport/enrich') {
    const win = clampWindow(state.llmSettings.passport_summary_posts, 20);
    state.passport = {
      ...state.passport, overview: state.passport.overview || 'LLM: контекст релиза SDK 2.0',
      gist: 'LLM: релиз сдвинут на пятницу', summary_posts_limit: win, summary_window_posts: win,
      pains: [...state.passport.pains, 'Нет владельца релиза'], enriched_at: '2025-01-15T10:05:00Z',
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
  return { id: match?.[1] ?? 't1', messages: state.messages, passport: state.passport, last_is_me: match?.[1] === 't2', me_user_id: state.me.id };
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

function routeLlm(call: MockCall, state: MockState): unknown {
  const reason = state.llmAvailable ? null : state.llmStatusReason;
  const modelIds = state.llmModels.map((m) => m.id);
  const llm = state.llmSettings;
  if (call.path.startsWith('/llm/status')) {
    return {
      llm_available: state.llmAvailable, llm_status_reason: reason, llm_checked_at: BASE_TS,
      base_url: llm.base_url, model: llm.model, has_token: llm.has_token, token_source: llm.token_source,
      passport_summary_posts: llm.passport_summary_posts, models: state.llmModels, available_models: modelIds,
    };
  }
  if (call.path.startsWith('/settings/llm/models')) {
    const def = modelIds[0] ?? null;
    return { ok: state.llmAvailable, models: state.llmModels, default_model: def, recommended_model: def, base_url: llm.base_url, llm_available: state.llmAvailable, llm_status_reason: reason, llm_checked_at: BASE_TS };
  }
  if (call.path.startsWith('/settings/llm/test')) return { ok: state.llmAvailable, status: state.llmAvailable ? 200 : 503, available_models: modelIds };
  if (call.method === 'PATCH' && call.body) {
    const p = call.body;
    state.llmSettings = {
      ...llm,
      ...(typeof p.base_url === 'string' ? { base_url: p.base_url } : {}),
      ...(typeof p.model === 'string' ? { model: p.model } : {}),
      ...(typeof p.reasoning_effort === 'string' ? { reasoning_effort: p.reasoning_effort as ReasoningMode } : {}),
      ...(p.search_reasoning_effort !== undefined ? { search_reasoning_effort: p.search_reasoning_effort as ReasoningMode | null } : {}),
      ...(p.passport_summary_posts !== undefined ? { passport_summary_posts: clampWindow(p.passport_summary_posts, llm.passport_summary_posts) } : {}),
      ...(typeof p.token === 'string' && p.token.trim() ? { has_token: true, token_source: 'saved' as const } : {}),
    };
  }
  return { settings: state.llmSettings, has_token: state.llmSettings.has_token, token_source: state.llmSettings.token_source, llm_available: state.llmAvailable, llm_status_reason: reason, llm_checked_at: BASE_TS };
}

function routeUiSettings(call: MockCall, state: MockState): unknown {
  const url = new URL(`http://localhost${call.path.startsWith('/') ? call.path : `/${call.path}`}`);
  const body = (call.body ?? {}) as Record<string, unknown>;
  const isV2 = url.searchParams.get('schema') === '2' || body.schema_version === 2 || Object.hasOwn(body, 'appearance');
  if (call.method === 'PATCH') {
    if (isV2) {
      const next = (body.settings && typeof body.settings === 'object' ? body.settings : body) as Record<string, unknown>;
      if (typeof next.theme === 'string') state.uiAppearanceV2 = { ...state.uiAppearanceV2, theme: next.theme };
      if (next.appearance && typeof next.appearance === 'object') {
        state.uiAppearanceV2 = { ...state.uiAppearanceV2, appearance: { ...state.uiAppearanceV2.appearance, ...(next.appearance as Record<string, unknown>) } };
      }
      return { settings: state.uiAppearanceV2, capabilities: { schema: 2, overrides: true, presets: [] }, rev: 1 };
    }
    if (body.theme !== undefined && (typeof body.theme !== 'string' || !VALID_THEMES.has(body.theme))) throw new Error(`INVALID_THEME: ${String(body.theme)}`);
    if (typeof body.theme === 'string') state.uiSettings = { theme: body.theme as typeof state.uiSettings.theme };
    return { settings: state.uiSettings };
  }
  return isV2 ? { settings: state.uiAppearanceV2, capabilities: { schema: 2, overrides: true, presets: [] }, rev: 1 } : { settings: state.uiSettings };
}

function route(call: MockCall, state: MockState): unknown {
  if (call.path.startsWith('/health')) return { ok: true, port: 8787, data_dir: '/tmp/mostiq-test' };
  if (call.path.startsWith('/mm/send/prepare')) return buildPrepareMmSend(call.body, state);
  if (call.path.startsWith('/mm/session')) return { mm_url: 'https://mm.example.test', has_session: true, status: 'connected' };
  if (call.path.startsWith('/me')) return state.me;
  if (call.path.startsWith('/users')) return { users: [] };
  if (call.path.startsWith('/inbox')) return { threads: state.threads, generated_at: 1, counters: {} }; // форма реального Core: вкладки уже отфильтрованы на сервере
  if (call.path.startsWith('/search/visited')) return { ok: true, visited: [] };
  if (call.path.startsWith('/search')) return { hits: state.hits, llm_fast_mode: call.path.includes('llm=1'), llm_latency_ms: call.path.includes('llm=1') ? 42 : 3 };
  if (call.path.startsWith('/notifications')) return { notifications: state.notifications };
  if (call.path.startsWith('/llm/status') || call.path.startsWith('/settings/llm')) return routeLlm(call, state);
  if (call.path.startsWith('/settings/notifications')) return { settings: { default_silent: true, mention_override: true, mention_sound_enabled: true } };
  if (call.path.startsWith('/settings/ui/workspace')) {
    if (call.method === 'PATCH') state.workspace = { ...state.workspace, ...(call.body ?? {}), rev: state.workspace.rev + 1 };
    const { rev, ...settings } = state.workspace;
    return { settings, rev };
  }
  if (call.path.startsWith('/settings/ui')) return routeUiSettings(call, state);
  if (call.path.startsWith('/channels/') && call.path.includes('/threads')) return { items: state.threads };
  if (call.path.startsWith('/channels/') && call.path.includes('/posts')) return { channel_id: 'ch-1', posts: state.messages, has_more_before: false, has_more_after: false };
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
  const confirmSendCalls: MmConfirmSendPayload[] = [];
  const listeners: ((event: CoreEvent) => void)[] = [];
  const bridge: MmBridge = {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      const call: MockCall = { path, method: init?.method ?? 'GET', body: (init?.body ?? null) as Record<string, unknown> | null };
      calls.push(call);
      return route(call, state) as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 4242, dataDir: '/tmp/mostiq-test', restarts: 0 }; },
    onEvent(callback) { listeners.push(callback); return () => { const i = listeners.indexOf(callback); if (i >= 0) listeners.splice(i, 1); }; },
    async toast() {},
  };
  const mmConfirmSend = async (payload: MmConfirmSendPayload): Promise<MmConfirmSendResult> => {
    const clean: MmConfirmSendPayload = { thread_id: payload.thread_id, text: payload.text };
    confirmSendCalls.push(clean);
    const preview = buildPrepareMmSend(clean as unknown as Record<string, unknown>, state);
    return { ok: true, post_id: `p-sent-${confirmSendCalls.length}`, thread_id: clean.thread_id, channel_id: preview.channel_id, root_id: preview.root_id, preview };
  };
  window.mmApi = bridge;
  window.mostiq = { mmConfirmSend };
  return { calls, confirmSendCalls, state, emit: (event: CoreEvent) => listeners.forEach((listener) => listener(event)) };
}
