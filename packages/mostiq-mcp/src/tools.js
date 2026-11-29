// Инструменты MCP: только чтение локального архива + локальные операции анти-шума/LLM.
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

function enc(value) {
  return encodeURIComponent(value);
}

const TABS = 'all|mentions|unread|muted';

export const TOOLS = [
  {
    name: 'mm_inbox',
    description: `Инбоксы локального mm-core (анти-шум). Только чтение локальной БД. Вкладки: ${TABS}.`,
    inputSchema: {
      type: 'object',
      properties: {
        tab: { type: 'string', description: `Вкладка инбокса: ${TABS}` },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      additionalProperties: false,
    },
    run: (client, args) => client.call('GET', ['/api/inbox', '/inbox'], {
      query: { tab: str(args, 'tab', false) ?? 'all', limit: int(args, 'limit', 50, 200) },
    }),
  },
  {
    name: 'mm_search',
    description: 'Полнотекстовый поиск по локальному архиву Mattermost (read-only).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Поисковый запрос' },
        limit: { type: 'integer', minimum: 1, maximum: 200 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    run: (client, args) => client.call('GET', ['/api/search', '/search'], {
      query: { q: str(args, 'query'), limit: int(args, 'limit', 20, 200) },
    }),
  },
  {
    name: 'mm_get_thread',
    description: 'Тред целиком (сообщения + паспорт) из локальной БД.',
    inputSchema: {
      type: 'object',
      properties: { threadId: { type: 'string' } },
      required: ['threadId'],
      additionalProperties: false,
    },
    run: (client, args) => {
      const id = str(args, 'threadId');
      return client.call('GET', [`/api/threads/${enc(id)}`, `/api/thread/${enc(id)}`, `/threads/${enc(id)}`]);
    },
  },
  {
    name: 'mm_explain_thread',
    description: 'Объяснение ранжирования треда: сработавшие правила анти-шума и веса.',
    inputSchema: {
      type: 'object',
      properties: { threadId: { type: 'string' } },
      required: ['threadId'],
      additionalProperties: false,
    },
    run: (client, args) => {
      const id = str(args, 'threadId');
      return client.call('GET', [
        `/api/threads/${enc(id)}/explain`,
        `/api/explain/${enc(id)}`,
        `/explain/${enc(id)}`,
      ]);
    },
  },
  {
    name: 'mm_enrich_passport',
    description: 'Обогащение паспорта треда локальной LLM (только loopback). Ручные заголовки (title_locked=1) не перезаписываются.',
    inputSchema: {
      type: 'object',
      properties: { threadId: { type: 'string' } },
      required: ['threadId'],
      additionalProperties: false,
    },
    run: (client, args) => {
      const id = str(args, 'threadId');
      return client.call('POST', [
        `/api/threads/${enc(id)}/passport/enrich`,
        `/api/passport/${enc(id)}/enrich`,
        '/api/passport/enrich',
      ], { body: { threadId: id } });
    },
  },
  {
    name: 'mm_replay_rules',
    description: 'Переприменение правил анти-шума к локальной БД (dryRun по умолчанию безопасен).',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'string', description: 'ISO-дата начала окна' },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        dryRun: { type: 'boolean' },
        threadId: { type: 'string' },
      },
      additionalProperties: false,
    },
    run: (client, args) => client.call('POST', ['/api/replay', '/api/rules/replay'], {
      body: {
        since: str(args, 'since', false),
        limit: int(args, 'limit', 200, 500),
        dryRun: bool(args, 'dryRun', false),
        threadId: str(args, 'threadId', false),
      },
    }),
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
