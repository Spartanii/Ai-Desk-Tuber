#!/usr/bin/env node
/**
 * Zero-dependency stdio MCP (Model Context Protocol) server for LangCore Live2D Studio.
 *
 * Bridges standard MCP tool calls from Coding Agents (Claude Code, Codex, Cursor, OpenClaw)
 * or Neuro-sama-style orchestrators to the local Agent Driver HTTP bridge (`/api/agent/*`).
 *
 * Environment:
 *   AGENT_DRIVER_URL  Base URL of the running Vite dev server (default: http://127.0.0.1:5179)
 */

import { Buffer } from 'node:buffer';

const BASE_URL = (process.env.AGENT_DRIVER_URL || 'http://127.0.0.1:5179').replace(/\/+$/, '');
const BRIDGE_TIMEOUT_MS = 15_000;
const MAX_STDIN_LINE_BYTES = 10 * 1024 * 1024;
const SERVER_INFO = {
  name: 'langcore-live2d-agent-driver',
  version: '1.0.0',
};
const PROTOCOL_VERSION = '2024-11-05';

const TOOLS = [
  {
    name: 'avatar_get_capabilities',
    description:
      'Discover connected Live2D Studio/Pet clients, current characterId, available characters, expressions, and declarative character props.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'avatar_perform',
    description:
      'Drive the Live2D character with an atomic performance clip: speech (text visemes, audioUrl, or audioBase64), parameter keyframes, expression, props, and optional WebM recording. Supports FIFO streaming queue or instant barge-in interrupt.',
    inputSchema: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
        mode: { type: 'string', enum: ['queue', 'interrupt'] },
        characterId: { type: 'string' },
        expression: { type: 'string' },
        props: {
          type: 'object',
          additionalProperties: { type: 'boolean' },
        },
        speech: {
          type: 'object',
          properties: {
            text: { type: 'string' },
            audioUrl: { type: 'string' },
            audioBase64: { type: 'string' },
            audioMime: { type: 'string' },
            rate: { type: 'number' },
            durationSec: { type: 'number' },
          },
        },
        keyframes: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              t: { type: 'number' },
              ease: { type: 'string', enum: ['linear', 'easeIn', 'easeOut', 'easeInOut'] },
              params: {
                type: 'object',
                additionalProperties: { type: 'number' },
              },
            },
            required: ['t', 'params'],
          },
        },
        durationSec: { type: 'number' },
        record: {
          type: 'object',
          properties: {
            outputPath: { type: 'string' },
            fps: { type: 'number' },
            videoBitsPerSecond: { type: 'number' },
            mimeType: { type: 'string' },
          },
          required: ['outputPath'],
        },
      },
    },
  },
  {
    name: 'avatar_set_state',
    description:
      'Set the character semantic state (idle, listening, thinking, speaking, working, error), switch expression or character, or toggle declarative props.',
    inputSchema: {
      type: 'object',
      properties: {
        state: {
          type: 'string',
          enum: ['idle', 'listening', 'thinking', 'speaking', 'working', 'error'],
        },
        characterId: { type: 'string' },
        expression: { type: 'string' },
        props: {
          type: 'object',
          additionalProperties: { type: 'boolean' },
        },
        params: {
          type: 'object',
          additionalProperties: { type: 'number' },
        },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
      },
    },
  },
  {
    name: 'avatar_toggle_props',
    description:
      'Toggle declarative character props (use avatar_get_capabilities first to discover available prop IDs for the active character).',
    inputSchema: {
      type: 'object',
      properties: {
        props: {
          type: 'object',
          additionalProperties: { type: 'boolean' },
        },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
      },
      required: ['props'],
    },
  },
  {
    name: 'avatar_interrupt',
    description:
      'Immediately interrupt the active speech/performance clip and flush the queued clips (barge-in), smoothly blending back to idle.',
    inputSchema: {
      type: 'object',
      properties: {
        resetState: { type: 'boolean' },
        target: { type: 'string', enum: ['primary', 'studio', 'pet', 'all'] },
      },
    },
  },
];

function writeResponse(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

let bridgeMutationChain = Promise.resolve();

async function fetchBridge(method, pathname, body) {
  const init = {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(BRIDGE_TIMEOUT_MS);
  }
  const res = await fetch(`${BASE_URL}${pathname}`, init);
  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  return { ok: res.ok, status: res.status, data: parsed };
}

function callBridge(method, pathname, body) {
  if (method === 'GET' || method === 'HEAD') {
    return fetchBridge(method, pathname, body);
  }
  const task = bridgeMutationChain.then(() => fetchBridge(method, pathname, body));
  bridgeMutationChain = task.catch(() => undefined);
  return task;
}

async function executeTool(name, args) {
  const safeArgs = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'avatar_get_capabilities':
      return callBridge('GET', '/api/agent/status');
    case 'avatar_perform':
      return callBridge('POST', '/api/agent/perform', safeArgs);
    case 'avatar_set_state':
      return callBridge('POST', '/api/agent/state', safeArgs);
    case 'avatar_toggle_props':
      return callBridge('POST', '/api/agent/state', {
        props: safeArgs.props ?? {},
        target: safeArgs.target,
      });
    case 'avatar_interrupt':
      return callBridge('POST', '/api/agent/interrupt', safeArgs);
    default:
      return { ok: false, status: 400, data: { error: `Unknown tool: ${name}` } };
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  // Notifications have no id and expect no reply
  if (id === undefined || id === null) {
    return;
  }

  if (method === 'initialize') {
    writeResponse({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === 'ping') {
    writeResponse({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    writeResponse({
      jsonrpc: '2.0',
      id,
      result: { tools: TOOLS },
    });
    return;
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const toolArgs = params?.arguments;
    try {
      const outcome = await executeTool(toolName, toolArgs);
      const payload = outcome.ok
        ? outcome.data
        : {
            ...(outcome.data && typeof outcome.data === 'object' && !Array.isArray(outcome.data)
              ? outcome.data
              : { data: outcome.data }),
            status: outcome.status,
          };
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(payload, null, 2),
            },
          ],
          isError: !outcome.ok,
        },
      });
    } catch (err) {
      writeResponse({
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: false,
                error: `Bridge unreachable at ${BASE_URL}: ${err instanceof Error ? err.message : String(err)}`,
              }),
            },
          ],
          isError: true,
        },
      });
    }
    return;
  }

  writeResponse({
    jsonrpc: '2.0',
    id,
    error: {
      code: -32601,
      message: `Method not found: ${String(method)}`,
    },
  });
}

function processLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeResponse({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    writeResponse({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request' },
    });
    return;
  }
  void handleRequest(parsed);
}

let lineChunks = [];
let lineBytes = 0;
let droppingOversizedLine = false;

function handleStdinChunk(chunk) {
  let offset = 0;
  while (offset < chunk.length) {
    const nl = chunk.indexOf(0x0a, offset);
    if (nl === -1) {
      if (!droppingOversizedLine) {
        const part = chunk.subarray(offset);
        if (lineBytes + part.length > MAX_STDIN_LINE_BYTES) {
          lineChunks = [];
          lineBytes = 0;
          droppingOversizedLine = true;
          writeResponse({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: `Request line exceeds ${MAX_STDIN_LINE_BYTES} bytes` },
          });
        } else {
          lineChunks.push(part);
          lineBytes += part.length;
        }
      }
      break;
    }

    const part = chunk.subarray(offset, nl);
    offset = nl + 1;
    if (droppingOversizedLine) {
      droppingOversizedLine = false;
      continue;
    }
    if (lineBytes + part.length > MAX_STDIN_LINE_BYTES) {
      lineChunks = [];
      lineBytes = 0;
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: `Request line exceeds ${MAX_STDIN_LINE_BYTES} bytes` },
      });
      continue;
    }
    lineChunks.push(part);
    const full = Buffer.concat(lineChunks, lineBytes + part.length).toString('utf8');
    lineChunks = [];
    lineBytes = 0;
    processLine(full);
  }
}

process.stdin.on('data', (chunk) => {
  handleStdinChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
});
