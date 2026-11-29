// Разбор аргументов командной строки без внешних зависимостей.

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const BOOLEAN_FLAGS = new Set(['json', 'pretty', 'lock', 'dryRun', 'help', 'version', 'quiet']);
const SHORT_FLAGS = { h: 'help', j: 'json', p: 'pretty' };

function camel(key) {
  return key.replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
}

function looksLikeValue(token) {
  return token !== undefined && (!token.startsWith('-') || /^-\d/.test(token));
}

// Возвращает { command, args, flags }; флаги нормализуются в camelCase.
export function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-' || !token.startsWith('-')) {
      positional.push(token);
      continue;
    }
    const raw = token.replace(/^--?/, '');
    const eq = raw.indexOf('=');
    let key = eq >= 0 ? raw.slice(0, eq) : raw;
    let value = eq >= 0 ? raw.slice(eq + 1) : undefined;
    if (!token.startsWith('--')) key = SHORT_FLAGS[key] || key;
    key = camel(key);
    if (!key) throw new UsageError('Пустое имя флага');
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = value === undefined ? true : value !== 'false';
      continue;
    }
    if (value === undefined) {
      if (!looksLikeValue(argv[i + 1])) throw new UsageError(`Флаг --${key} требует значения`);
      value = argv[i + 1];
      i += 1;
    }
    flags[key] = value;
  }
  return { command: positional[0] ?? null, args: positional.slice(1), flags };
}
