// Запуск mm-cli / mm-mcp дочерними процессами для интеграционных тестов.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CLI_PATH = fileURLToPath(new URL('../../../mostiq-cli/src/cli.js', import.meta.url));
export const MCP_PATH = fileURLToPath(new URL('../../../mostiq-mcp/src/mcp.js', import.meta.url));

export function runNode(script, args, env = {}, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, json: () => JSON.parse(stdout) });
    });
    child.stdin.end();
  });
}

export function runCli(args, ctx, env = {}) {
  return runNode(CLI_PATH, args, { MM_CLIENT_URL: ctx.url, MM_CLIENT_DATA_DIR: ctx.dir, ...env });
}

export function startMcp(ctx, env = {}) {
  const child = spawn(process.execPath, [MCP_PATH], {
    env: { ...process.env, MM_CLIENT_URL: ctx.url, MM_CLIENT_DATA_DIR: ctx.dir, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  const received = [];
  let nextId = 1;
  let buffer = '';
  let stderr = '';
  const exitPromise = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  child.stderr.on('data', (d) => { stderr += d; });
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');
      if (!line) continue;
      const message = JSON.parse(line);
      received.push(message);
      const resolvePending = pending.get(message.id);
      if (resolvePending) {
        pending.delete(message.id);
        resolvePending(message);
      }
    }
  });
  return {
    received: () => received.slice(),
    stderr: () => stderr,
    wait: async () => ({ code: await exitPromise, stderr }),
    request(method, params) {
      const id = nextId;
      nextId += 1;
      const promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Таймаут ответа на ${method}`));
        }, 15000);
        pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return promise;
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
    async close() {
      if (child.exitCode === null) child.stdin.end();
      await exitPromise;
    },
  };
}

export async function withMcp(ctx, fn, env = {}) {
  const mcp = startMcp(ctx, env);
  try {
    await mcp.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'mm-test', version: '1.0.0' },
    });
    mcp.notify('notifications/initialized');
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}
