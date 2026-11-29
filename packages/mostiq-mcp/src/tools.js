// Инструменты MCP: только чтение локального архива + локальные операции анти-шума/уведомлений/LLM.
// Инструментов записи в корпоративный Mattermost нет физически.

export class ToolArgError extends Error {
  constructor(message) { super(message); this.name = 'ToolArgError'; }
}

function str(args, key, required = true) {
  const value = args?.[key];
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw new ToolArgError(`Обязательный аргумент ${key} отсутствует`);
    return undefined;
  }
  return String(value);
}

function int(args, key, fallback, max = 500) {
  const value = args?.[key];
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > max) throw new ToolArgError(`Аргумент ${key} должен быть целым 1..${max}`);
  return n;
}

function bool(args, key, fallback = false) {
  const value = args?.[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new ToolArgError(`Аргумент ${key} должен быть boolean`);
  return value;
}

const enc = (value) => encodeURIComponent(value);
const TABS = 'all|mentions|unread|muted';

function runLlmSettings(client, args) {
  const action = str(args, 'action', false) ?? 'get';
  if (action === 'test') return client.testLlm();
  const patch = {};
  if (args?.enabled !== undefined) patch.enabled = bool(args, 'enabled');
  if (args?.base_url !== undefined) patch.base_url = str(args, 'base_url');
  if (args?.model !== undefined) patch.model = str(args, 'model');
  if (args?.timeout_ms !== undefined) patch.timeout_ms = int(args, 'timeout_ms', 15000, 120000);
  if (Object.hasOwn(args ?? {}, 'token')) patch.token = args.token === null ? null : String(args.token);
  if (action === 'set' || Object.keys(patch).length > 0) return client.updateLlmSettings(patch);
  return client.getLlmSettings();
}

export const TOOLS = [
  {
    name: 'mm_inbox',
    description: `Инбоксы локального mm-core (анти-шум). Только чтение локальной БД. Вкладки: ${TABS}.`,
    inputSchema: { type: 'object', properties: { tab: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 } }, additionalProperties: false },
    run: (client, args) => client.call('GET', ['/api/v1/inbox', '/api/inbox', '/inbox'], {
      query: { tab: str(args, 'tab', false) ?? 'all', limit: int(args, 'limit', 50, 200) },
    }),
  },
  {
    name: 'mm_search',
    description: 'Полнотекстовый поиск по локальному архиву Mattermost (read-only) с флагом visited и llm_status.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 }, llm: { type: 'boolean' } }, required: ['query'], additionalProperties: false },
    run: (client, args) => client.search(str(args, 'query'), { limit: int(args, 'limit', 20, 200), llm: bool(args, 'llm', false) }),
  },
  {
    name: 'mm_get_thread',
    description: 'Тред целиком (сообщения + паспорт) из локальной БД.',
    inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'], additionalProperties: false },
    run: (client, args) => client.call('GET', [`/api/v1/threads/${enc(str(args, 'threadId'))}`, `/api/threads/${enc(args.threadId)}`]),
  },
  {
    name: 'mm_explain_thread',
    description: 'Объяснение ранжирования треда: сработавшие правила анти-шума и веса.',
    inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'], additionalProperties: false },
    run: (client, args) => client.call('GET', [`/api/v1/threads/${enc(str(args, 'threadId'))}/explain`, `/api/threads/${enc(args.threadId)}/explain`]),
  },
  {
    name: 'mm_enrich_passport',
    description: 'Обогащение паспорта треда локальной LLM. Ручные заголовки (title_locked=1) не перезаписываются.',
    inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'], additionalProperties: false },
    run: (client, args) => client.enrichThread(str(args, 'threadId')),
  },
  {
    name: 'mm_replay_rules',
    description: 'Переприменение правил анти-шума к локальной БД.',
    inputSchema: { type: 'object', properties: { since: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 500 }, dryRun: { type: 'boolean' }, threadId: { type: 'string' } }, additionalProperties: false },
    run: (client, args) => client.call('POST', ['/api/v1/mute-rules/replay', '/api/replay'], {
      body: { since: str(args, 'since', false), limit: int(args, 'limit', 200, 500), dryRun: bool(args, 'dryRun', false), threadId: str(args, 'threadId', false) },
    }),
  },
  {
    name: 'mostiq_me',
    description: 'Текущий пользователь Mattermost (me_id и профиль) из локальной БД.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (client) => client.me(),
  },
  {
    name: 'mostiq_mark_visited',
    description: 'Управление историей просмотренных тредов поиска (mark/list/clear).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['mark', 'list', 'clear'] },
        threadId: { type: 'string' },
        query: { type: 'string' },
      },
      additionalProperties: false,
    },
    run: (client, args) => {
      const action = str(args, 'action', false) ?? 'mark';
      if (action === 'list') return client.listVisited();
      if (action === 'clear') return client.clearVisited(args?.threadId ? { thread_id: str(args, 'threadId') } : {});
      return client.markVisited({ thread_id: str(args, 'threadId'), query: str(args, 'query', false) ?? '' });
    },
  },
  {
    name: 'mostiq_channel_notifications',
    description: 'Настройка уведомлений канала (notify_enabled, sound_enabled, is_alert).',
    inputSchema: {
      type: 'object',
      properties: { channelId: { type: 'string' }, notify_enabled: { type: 'boolean' }, sound_enabled: { type: 'boolean' }, is_alert: { type: 'boolean' } },
      required: ['channelId'],
      additionalProperties: false,
    },
    run: (client, args) => {
      const body = {};
      if (args?.notify_enabled !== undefined) body.notify_enabled = bool(args, 'notify_enabled');
      if (args?.sound_enabled !== undefined) body.sound_enabled = bool(args, 'sound_enabled');
      if (args?.is_alert !== undefined) body.is_alert = bool(args, 'is_alert');
      if (!Object.keys(body).length) throw new ToolArgError('Нужен хотя бы один флаг: notify_enabled, sound_enabled или is_alert');
      return client.setChannelNotifications(str(args, 'channelId'), body);
    },
  },
  {
    name: 'mostiq_detect_alerts',
    description: 'Обнаружение alert-каналов по маскам (alert*, inc*) с опциональным применением.',
    inputSchema: {
      type: 'object',
      properties: { apply: { type: 'boolean' }, masks: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    },
    run: (client, args) => {
      const masks = Array.isArray(args?.masks) ? args.masks.map((m) => String(m).trim()).filter(Boolean) : undefined;
      return client.detectAlerts({ apply: bool(args, 'apply', false), masks });
    },
  },
  {
    name: 'mostiq_llm_settings',
    description: 'Чтение/обновление/тест настроек LLM (write-only token хранится в secret-store и никогда не возвращается).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set', 'test'] },
        enabled: { type: 'boolean' },
        base_url: { type: 'string' },
        model: { type: 'string' },
        timeout_ms: { type: 'integer', minimum: 500, maximum: 120000 },
        token: { type: ['string', 'null'] },
      },
      additionalProperties: false,
    },
    run: runLlmSettings,
  },
  {
    name: 'mostiq_enrich_thread',
    description: 'Ручной запуск LLM-обогащения паспорта треда.',
    inputSchema: { type: 'object', properties: { threadId: { type: 'string' } }, required: ['threadId'], additionalProperties: false },
    run: (client, args) => client.enrichThread(str(args, 'threadId')),
  },
];

export function toolDescriptors() {
  return TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

export function findTool(name) {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

export async function callTool(client, name, args) {
  const tool = findTool(name);
  if (!tool) throw new ToolArgError(`Неизвестный инструмент: ${name}`);
  return tool.run(client, args ?? {});
}
