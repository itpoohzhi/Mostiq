#!/usr/bin/env node
// Точка входа mm-cli: разбор аргументов, вызов API, форматирование, коды выхода.
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs, UsageError } from './args.js';
import { resolveConfig, ConfigError } from './config.js';
import { createClient, ApiError, TransportError } from './client.js';
import { COMMANDS, helpText } from './commands.js';
import { render } from './format.js';

function version() {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

function handleError(err, stderr) {
  if (err instanceof UsageError) {
    stderr.write(`Использование: ${err.message}\n`);
    return 2;
  }
  if (err instanceof TransportError) {
    stderr.write(`Транспорт: ${err.message}\n`);
    return 3;
  }
  if (err instanceof ApiError) {
    stderr.write(`API (${err.status}): ${err.message}\n`);
    return 1;
  }
  stderr.write(`Ошибка: ${err.message}\n`);
  return 1;
}

export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    stderr.write(`Использование: ${err.message}\n`);
    return 2;
  }
  const { command, args, flags } = parsed;
  if (flags.version) {
    stdout.write(`mostiq-cli ${version()}\n`);
    return 0;
  }
  if (flags.help || !command) {
    (flags.help ? stdout : stderr).write(`${helpText()}\n`);
    return flags.help ? 0 : 2;
  }
  const cmd = COMMANDS[command];
  if (!cmd) {
    stderr.write(`Неизвестная команда: ${command}\n\n${helpText()}\n`);
    return 2;
  }
  let client;
  try {
    client = createClient(resolveConfig(flags, env));
  } catch (err) {
    stderr.write(`Конфигурация: ${err.message}\n`);
    return err instanceof ConfigError ? 3 : 2;
  }
  try {
    const data = await cmd.run({ client, args, flags, env });
    stdout.write(`${render(command, data, flags)}\n`);
    return 0;
  } catch (err) {
    return handleError(err, stderr);
  }
}

function isMain() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(realpathSync(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => {
      process.stderr.write(`${err.stack ?? err.message}\n`);
      process.exitCode = 1;
    },
  );
}
