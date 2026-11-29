// Команды CLI: каждая — тонкий вызов HTTP API локального mm-core.
import { UsageError } from './args.js';

const SCOPES = ['thread', 'user', 'channel', 'keyword', 'pattern', 'rule'];

function needId(args, label) {
  const id = args[0];
  if (!id || !String(id).trim()) throw new UsageError(`Не указан ${label}`);
  return String(id);
}

function enc(id) {
  return encodeURIComponent(id);
}

function intFlag(flags, key, fallback) {
  if (flags[key] === undefined) return fallback;
  const n = Number(flags[key]);
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`Флаг --${key} должен быть целым > 0`);
  return n;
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
    return client.call('POST', [
      `/api/threads/${enc(id)}/passport`,
      `/api/passport/${enc(id)}`,
      '/api/passport/set',
    ], {
      body: {
        threadId: id,
        title: String(title),
        lock,
        title_locked: lock ? 1 : 0,
        title_source: 'manual',
      },
    });
  }
  if (action === 'enrich') {
    if (!id) throw new UsageError('Не указан threadId');
    return client.call('POST', [
      `/api/threads/${enc(id)}/passport/enrich`,
      `/api/passport/${enc(id)}/enrich`,
      '/api/passport/enrich',
    ], { body: { threadId: id } });
  }
  throw new UsageError('Ожидается: passport set <id> --title ... [--lock] | passport enrich <id>');
}

export const COMMANDS = {
  health: {
    usage: 'health',
    help: 'Доступность локального mm-core',
    run: ({ client }) => client.call('GET', ['/health', '/api/health']),
  },
  inbox: {
    usage: 'inbox [--tab all|mentions|unread|muted] [--limit N]',
    help: 'Инбоксы (анти-шум) из локальной БД',
    run: ({ client, args, flags }) => client.call('GET', ['/api/inbox', '/inbox'], {
      query: { tab: flags.tab ?? args[0] ?? 'all', limit: intFlag(flags, 'limit', 50) },
    }),
  },
  search: {
    usage: 'search <query> [--limit N]',
    help: 'Поиск по локальному архиву сообщений',
    run: ({ client, args, flags }) => {
      const query = flags.query ?? args.join(' ');
      if (!query || !String(query).trim()) throw new UsageError('Не указан поисковый запрос');
      return client.call('GET', ['/api/search', '/search'], {
        query: { q: String(query), limit: intFlag(flags, 'limit', 20) },
      });
    },
  },
  thread: {
    usage: 'thread <id>',
    help: 'Тред целиком из локальной БД',
    run: ({ client, args }) => {
      const id = needId(args, 'threadId');
      return client.call('GET', [`/api/threads/${enc(id)}`, `/api/thread/${enc(id)}`, `/threads/${enc(id)}`]);
    },
  },
  passport: {
    usage: 'passport set <id> --title ... [--lock] | passport enrich <id>',
    help: 'Паспорт треда: ручное имя/фиксация или локальное LLM-обогащение',
    run: passportRun,
  },
  mute: {
    usage: 'mute <scope> <value> [--reason ...] [--ttl N]',
    help: 'Правило анти-шума (локально, в MM ничего не пишется)',
    run: ({ client, args, flags }) => client.call('POST', ['/api/mute', '/api/anti-noise/mute'], {
      body: muteBody(args, flags),
    }),
  },
  unmute: {
    usage: 'unmute <scope> <value> | unmute --rule <ruleId>',
    help: 'Снятие правила анти-шума',
    run: ({ client, args, flags }) => client.call('POST', ['/api/unmute', '/api/anti-noise/unmute'], {
      body: muteBody(args, flags),
    }),
  },
  undo: {
    usage: 'undo <auditId>',
    help: 'Откат действия по audit-записи',
    run: ({ client, args }) => {
      const id = needId(args, 'auditId');
      return client.call('POST', [`/api/undo/${enc(id)}`, '/api/undo'], { body: { auditId: id } });
    },
  },
  replay: {
    usage: 'replay [--since ISO] [--limit N] [--dry-run] [--thread <id>]',
    help: 'Переприменение правил анти-шума к локальной БД',
    run: ({ client, flags }) => client.call('POST', ['/api/replay', '/api/rules/replay'], {
      body: {
        since: flags.since,
        limit: intFlag(flags, 'limit', 200),
        dryRun: flags.dryRun === true,
        threadId: flags.thread,
      },
    }),
  },
  explain: {
    usage: 'explain <threadId>',
    help: 'Объяснение ранжирования и сработавших правил',
    run: ({ client, args }) => {
      const id = needId(args, 'threadId');
      return client.call('GET', [
        `/api/threads/${enc(id)}/explain`,
        `/api/explain/${enc(id)}`,
        `/explain/${enc(id)}`,
      ]);
    },
  },
};

export function helpText() {
  const lines = [
    'mm-cli — тонкий клиент локального mm-core (100% read-only к Mattermost)',
    '',
    'Использование: mm-cli <команда> [аргументы] [флаги]',
    '',
    'Команды:',
  ];
  for (const cmd of Object.values(COMMANDS)) lines.push(`  ${cmd.usage.padEnd(56)} ${cmd.help}`);
  lines.push(
    '',
    'Глобальные флаги: --json | --pretty | --url <url> | --token <token> | --data-dir <dir> | --timeout <ms> | --help | --version',
    'Конфигурация: MM_CLIENT_URL или <MM_CLIENT_DATA_DIR>/server.json; токен — api.token или api-token',
    'Коды выхода: 0 успех, 1 ошибка API, 2 ошибка использования, 3 конфигурация/транспорт',
  );
  return lines.join('\n');
}
