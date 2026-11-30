// Команды CLI: каждая — тонкий вызов HTTP API локального mostiq-core.
import { UsageError } from './args.js';

const SCOPES = ['thread', 'user', 'channel', 'keyword', 'pattern', 'rule'];

function needId(args, label) {
  const id = args[0];
  if (!id || !String(id).trim()) throw new UsageError(`Не указан ${label}`);
  return String(id);
}

const enc = (id) => encodeURIComponent(id);

function intFlag(flags, key, fallback) {
  if (flags[key] === undefined) return fallback;
  const n = Number(flags[key]);
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`Флаг --${key} должен быть целым > 0`);
  return n;
}

function boolFlag(flags, ...keys) {
  for (const key of keys) {
    const val = flags[key];
    if (val === undefined) continue;
    if (val === true || val === 1 || val === '1' || val === 'true') return true;
    if (val === false || val === 0 || val === '0' || val === 'false') return false;
    throw new UsageError(`Флаг --${key} ожидает 0|1|true|false`);
  }
  return undefined;
}

function muteTarget(args, flags) {
  let scope = flags.scope || SCOPES.find((s) => flags[s] !== undefined) || null;
  let value = scope ? flags[scope] : undefined;
  if (!scope && args.length >= 2 && SCOPES.includes(args[0])) {
    scope = args[0];
    value = args[1];
  }
  if (!scope && args.length === 1) {
    scope = 'thread';
    value = args[0];
  }
  if (scope && (value === undefined || value === '')) value = args[0];
  if (!scope || !value) throw new UsageError('Укажите цель: <thread|user|channel|keyword|pattern|rule> <значение>');
  if (!SCOPES.includes(scope)) throw new UsageError(`Неизвестный scope: ${scope}`);
  return { scope, value: String(value) };
}

function muteBody(args, flags) {
  const { scope, value } = muteTarget(args, flags);
  const body = { scope, value, target: value };
  if (scope === 'thread') body.threadId = value;
  if (scope === 'user') body.userId = value;
  if (scope === 'channel') body.channelId = value;
  if (scope === 'pattern' || scope === 'keyword') body.pattern = value;
  if (scope === 'rule') body.ruleId = value;
  if (flags.reason) body.reason = String(flags.reason);
  if (flags.ttl !== undefined) body.ttlSeconds = intFlag(flags, 'ttl');
  return body;
}

function passportRun({ client, args, flags }) {
  const action = args[0];
  const id = args[1];
  if (action === 'set') {
    if (!id) throw new UsageError('Не указан threadId');
    const title = flags.title;
    if (!title || !String(title).trim()) throw new UsageError('Не указан --title');
    const lock = flags.lock === true;
    return client.call('POST', [`/api/v1/threads/${enc(id)}/passport`, `/api/threads/${enc(id)}/passport`], {
      body: { threadId: id, title: String(title), lock, title_locked: lock ? 1 : 0, title_source: 'manual' },
    });
  }
  if (action === 'enrich') {
    if (!id) throw new UsageError('Не указан threadId');
    return client.enrichThread(id);
  }
  throw new UsageError('Ожидается: passport set <id> --title ... [--lock] | passport enrich <id>');
}

function visitedRun({ client, args, flags }) {
  const sub = args[0];
  if (!sub || sub === 'list') return client.listVisited(flags.limit !== undefined ? intFlag(flags, 'limit') : undefined);
  if (sub === 'clear' || sub === 'delete') return client.clearVisited(args[1] ? { thread_id: args[1] } : {});
  const threadId = sub === 'mark' ? args[1] : sub;
  if (!threadId || !String(threadId).trim()) throw new UsageError('Ожидается: visited [list | mark <threadId> | clear [<threadId>]]');
  return client.markVisited({ thread_id: String(threadId), query: flags.query ? String(flags.query) : '' });
}

function channelNotifyRun({ client, args, flags }) {
  const id = needId(args, 'channelId');
  const notifyEnabled = boolFlag(flags, 'notify', 'notifyEnabled', 'notify-enabled');
  const soundEnabled = boolFlag(flags, 'sound', 'soundEnabled', 'sound-enabled');
  const isAlert = boolFlag(flags, 'alert', 'isAlert', 'is-alert');
  const body = {};
  if (notifyEnabled !== undefined) body.notify_enabled = notifyEnabled;
  if (soundEnabled !== undefined) body.sound_enabled = soundEnabled;
  if (isAlert !== undefined) body.is_alert = isAlert;
  if (!Object.keys(body).length) throw new UsageError('Укажите хотя бы один флаг: --notify 0|1, --sound 0|1, --alert 0|1');
  return client.setChannelNotifications(id, body);
}

function llmConfigRun({ client, flags }) {
  const patch = {};
  const baseUrl = flags.baseUrl ?? flags['base-url'];
  if (baseUrl !== undefined) patch.base_url = String(baseUrl);
  if (flags.model !== undefined) patch.model = String(flags.model);
  const enabled = boolFlag(flags, 'enabled');
  if (enabled !== undefined) patch.enabled = enabled;
  if (flags.timeoutMs !== undefined || flags['timeout-ms'] !== undefined) {
    patch.timeout_ms = intFlag(flags, flags.timeoutMs !== undefined ? 'timeoutMs' : 'timeout-ms');
  }
  if (flags.clearToken || flags['clear-token']) patch.token = null;
  else if (flags.token !== undefined) patch.token = String(flags.token);
  return Object.keys(patch).length ? client.updateLlmSettings(patch) : client.getLlmSettings();
}

export const COMMANDS = {
  health: { usage: 'health', help: 'Доступность локального mostiq-core', run: ({ client }) => client.call('GET', ['/api/v1/health', '/health']) },
  me: { usage: 'me', help: 'Текущий пользователь Mattermost (me_id и профиль)', run: ({ client }) => client.me() },
  inbox: {
    usage: 'inbox [--tab all|mentions|unread|muted] [--limit N]',
    help: 'Инбоксы (анти-шум) из локальной БД',
    run: ({ client, args, flags }) => client.call('GET', ['/api/v1/inbox', '/api/inbox', '/inbox'], {
      query: { tab: flags.tab ?? args[0] ?? 'all', limit: intFlag(flags, 'limit', 50) },
    }),
  },
  search: {
    usage: 'search <query> [--limit N] [--llm]',
    help: 'Поиск по локальному архиву сообщений',
    run: ({ client, args, flags }) => {
      const query = flags.query ?? args.join(' ');
      if (!query || !String(query).trim()) throw new UsageError('Не указан поисковый запрос');
      return client.search(String(query), { limit: intFlag(flags, 'limit', 20), llm: Boolean(flags.llm) });
    },
  },
  visited: {
    usage: 'visited [list | mark <threadId> [--query ...] | clear [<threadId>]]',
    help: 'История просмотренных результатов поиска',
    run: visitedRun,
  },
  thread: {
    usage: 'thread <id>',
    help: 'Тред целиком из локальной БД',
    run: ({ client, args }) => client.call('GET', [`/api/v1/threads/${enc(needId(args, 'threadId'))}`, `/api/threads/${enc(args[0])}`]),
  },
  passport: {
    usage: 'passport set <id> --title ... [--lock] | passport enrich <id>',
    help: 'Паспорт треда: ручное имя/фиксация или локальное LLM-обогащение',
    run: passportRun,
  },
  enrich: {
    usage: 'enrich <threadId>',
    help: 'Ручное LLM-обогащение паспорта треда',
    run: ({ client, args }) => client.enrichThread(needId(args, 'threadId')),
  },
  'channel-notify': {
    usage: 'channel-notify <channelId> [--notify 0|1] [--sound 0|1] [--alert 0|1]',
    help: 'Настройка уведомлений, звука и флага alert для канала',
    run: channelNotifyRun,
  },
  'detect-alerts': {
    usage: 'detect-alerts [--masks alert*,inc*] [--apply]',
    help: 'Поиск alert-каналов по маскам (alert*, inc*)',
    run: ({ client, flags }) => {
      const rawMasks = flags.masks;
      const masks = typeof rawMasks === 'string' ? rawMasks.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
      return client.detectAlerts({ masks, apply: Boolean(boolFlag(flags, 'apply')) });
    },
  },
  'llm-config': {
    usage: 'llm-config [--base-url URL] [--model NAME] [--enabled 0|1] [--token TOKEN] [--clear-token]',
    help: 'Просмотр/обновление конфигурации LLM (токен write-only, не возвращается)',
    run: llmConfigRun,
  },
  'llm-test': {
    usage: 'llm-test',
    help: 'Проверка доступности настроенного LLM endpoint',
    run: ({ client }) => client.testLlm(),
  },
  mute: {
    usage: 'mute <scope> <value> [--reason ...] [--ttl N]',
    help: 'Правило анти-шума (локально, в MM ничего не пишется)',
    run: ({ client, args, flags }) => client.call('POST', ['/api/v1/mute-rules', '/api/mute'], { body: muteBody(args, flags) }),
  },
  unmute: {
    usage: 'unmute <scope> <value> | unmute --rule <ruleId>',
    help: 'Снятие правила анти-шума',
    run: ({ client, args, flags }) => client.call('POST', ['/api/unmute', '/api/anti-noise/unmute'], { body: muteBody(args, flags) }),
  },
  undo: {
    usage: 'undo <auditId>',
    help: 'Откат действия по audit-записи',
    run: ({ client, args }) => client.call('POST', [`/api/v1/mute-rules/undo/${enc(needId(args, 'auditId'))}`, `/api/undo/${enc(args[0])}`], { body: { auditId: args[0] } }),
  },
  replay: {
    usage: 'replay [--since ISO] [--limit N] [--dry-run] [--thread <id>]',
    help: 'Переприменение правил анти-шума к локальной БД',
    run: ({ client, flags }) => client.call('POST', ['/api/v1/mute-rules/replay', '/api/replay'], {
      body: { since: flags.since, limit: intFlag(flags, 'limit', 200), dryRun: flags.dryRun === true, threadId: flags.thread },
    }),
  },
  explain: {
    usage: 'explain <threadId>',
    help: 'Объяснение ранжирования и сработавших правил',
    run: ({ client, args }) => client.call('GET', [`/api/v1/threads/${enc(needId(args, 'threadId'))}/explain`, `/api/threads/${enc(args[0])}/explain`, `/api/explain/${enc(args[0])}`]),
  },
};

export function helpText() {
  const lines = [
    'mostiq-cli — тонкий клиент локального mostiq-core (100% read-only к Mattermost)',
    '',
    'Использование: mostiq-cli <команда> [аргументы] [флаги]',
    '',
    'Команды:',
  ];
  for (const cmd of Object.values(COMMANDS)) lines.push(`  ${cmd.usage.padEnd(60)} ${cmd.help}`);
  lines.push(
    '',
    'Глобальные флаги: --json | --pretty | --url <url> | --token <token> | --data-dir <dir> | --timeout <ms> | --help | --version',
    'Конфигурация: MM_CLIENT_URL или <MM_CLIENT_DATA_DIR>/server.json; токен — api.token или api-token',
    'Коды выхода: 0 успех, 1 ошибка API, 2 ошибка использования, 3 конфигурация/транспорт',
  );
  return lines.join('\n');
}
