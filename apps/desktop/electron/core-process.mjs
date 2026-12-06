// Супервизор локального Core: запуск, мониторинг, рестарт с backoff. Без Electron.
import { spawn as nodeSpawn } from 'node:child_process';

export function stripProxyEnv(rawEnv) {
  const env = { ...rawEnv };
  if (rawEnv.MOSTIQ_KEEP_PROXY !== '1') {
    for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'NODE_USE_ENV_PROXY']) delete env[key];
  }
  return env;
}

export function createCoreSupervisor(options = {}) {
  const {
    entry,
    env = {},
    cwd,
    spawnImpl = nodeSpawn,
    execPath = process.execPath,
    log = () => {},
    maxRestarts = 5,
    restartDelayMs = 400,
    timer = setTimeout,
    clearTimer = clearTimeout,
  } = options;

  let child = null;
  let state = 'stopped';
  let restarts = 0;
  let lastError = null;
  let stopping = false;
  let pending = null;

  const status = () => ({
    state,
    pid: child ? (child.pid ?? null) : null,
    restarts,
    lastError,
  });

  function attach(stream, tag) {
    if (stream && typeof stream.on === 'function') {
      stream.on('data', (chunk) => log(tag, String(chunk).trim()));
    }
  }

  function start() {
    if (stopping || child) return status();
    state = 'starting';
    child = spawnImpl(execPath, [entry], {
      env: { ...stripProxyEnv(env), ELECTRON_RUN_AS_NODE: '1' },
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    attach(child.stdout, 'core:stdout');
    attach(child.stderr, 'core:stderr');
    child.on('error', (err) => {
      lastError = String(err);
      state = 'error';
    });
    child.on('exit', (code, signal) => onExit(code, signal));
    return status();
  }

  function onExit(code, signal) {
    child = null;
    if (stopping) {
      state = 'stopped';
      return;
    }
    lastError = `core exit code=${code} signal=${signal}`;
    state = 'error';
    if (restarts >= maxRestarts) return;
    restarts += 1;
    pending = timer(() => {
      pending = null;
      start();
    }, restartDelayMs * restarts);
  }

  function markReady() {
    if (child) state = 'ready';
    return status();
  }

  function stop() {
    stopping = true;
    if (pending !== null) {
      clearTimer(pending);
      pending = null;
    }
    if (child) child.kill('SIGTERM');
    else state = 'stopped';
    return status();
  }

  return { start, stop, status, markReady };
}
