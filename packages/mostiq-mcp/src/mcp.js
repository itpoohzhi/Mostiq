#!/usr/bin/env node
// Experimental stdio MCP-сервер (JSON-RPC 2.0) поверх HTTP API локального mm-core.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolveConfig, createClient, ApiError, TransportError } from './client.js';
import { toolDescriptors, callTool, ToolArgError } from './tools.js';
import { FrameDecoder, encodeMessage } from './framing.js';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'mostiq-mcp', version: '0.1.0' };
const INSTRUCTIONS = 'Experimental MCP поверх локального mm-core: 100% read-only к корпоративному Mattermost, '
  + 'все записи — только в MM_CLIENT_DATA_DIR, LLM — только loopback, ручные заголовки защищены.';

class MethodNotFound extends Error {}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

function initializeResult(params) {
  const requested = params?.protocolVersion;
  const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : '2024-11-05';
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    instructions: INSTRUCTIONS,
  };
}

async function toolCall(client, params) {
  const name = params?.name;
  if (typeof name !== 'string' || !name) throw new ToolArgError('Не указано имя инструмента (params.name)');
  if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== 'object')) {
    throw new ToolArgError('params.arguments должен быть объектом');
  }
  const data = await callTool(client, name, params.arguments ?? {});
  const result = { content: [{ type: 'text', text: JSON.stringify(data ?? null, null, 2) }], isError: false };
  if (data && typeof data === 'object' && !Array.isArray(data)) result.structuredContent = data;
  return result;
}

async function dispatch(client, method, params) {
  switch (method) {
    case 'initialize': return initializeResult(params);
    case 'ping': return {};
    case 'tools/list': return { tools: toolDescriptors() };
    case 'tools/call': return toolCall(client, params);
    default: throw new MethodNotFound(`Method not found: ${method}`);
  }
}

export function createHandler({ client, log = () => {} }) {
  return async function handle(message) {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return rpcError(message?.id, -32600, 'Invalid Request');
    }
    const { id, method, params } = message;
    const isNotification = id === undefined || id === null;
    if (method.startsWith('notifications/')) {
      log(method);
      return null;
    }
    try {
      const result = await dispatch(client, method, params);
      return isNotification ? null : rpcResult(id, result);
    } catch (err) {
      if (isNotification) return null;
      if (method === 'tools/call' && (err instanceof ApiError || err instanceof TransportError)) {
        return rpcResult(id, { content: [{ type: 'text', text: `${err.name}: ${err.message}` }], isError: true });
      }
      if (err instanceof ToolArgError) return rpcError(id, -32602, err.message);
      if (err instanceof MethodNotFound) return rpcError(id, -32601, err.message);
      return rpcError(id, -32603, `Internal error: ${err.message}`);
    }
  };
}

async function emit(handle, message, stdout) {
  const batch = Array.isArray(message) ? message : [message];
  const responses = [];
  for (const item of batch) {
    if (item && item.__parseError) {
      responses.push(rpcError(null, -32700, 'Parse error'));
      continue;
    }
    const response = await handle(item);
    if (response) responses.push(response);
  }
  if (!responses.length) return;
  stdout.write(encodeMessage(Array.isArray(message) ? responses : responses[0]));
}

export async function serve({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  let client;
  try {
    client = createClient(resolveConfig({}, env));
  } catch (err) {
    stderr.write(`mm-mcp: конфигурация: ${err.message}\n`);
    return 3;
  }
  const handle = createHandler({ client, log: (method) => stderr.write(`mm-mcp: ${method}\n`) });
  const decoder = new FrameDecoder();
  let queue = Promise.resolve();
  stdin.setEncoding('utf8');
  stdin.on('data', (chunk) => {
    const messages = decoder.push(chunk);
    queue = queue
      .then(async () => {
        for (const message of messages) await emit(handle, message, stdout);
      })
      .catch((err) => stderr.write(`mm-mcp: ${err.message}\n`));
  });
  stderr.write(`mm-mcp (experimental) stdio готов: ${client.config.baseUrl}\n`);
  await new Promise((resolve) => {
    stdin.on('end', resolve);
    stdin.on('close', resolve);
  });
  await queue;
  return 0;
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
  serve().then(
    (code) => { process.exitCode = code; },
    (err) => {
      process.stderr.write(`${err.stack ?? err.message}\n`);
      process.exitCode = 1;
    },
  );
}
