#!/usr/bin/env node
/**
 * Lightweight local hook bridge for Antigravity / Gemini desktop clients.
 * Reads hook JSON from stdin (or CLI flags), authenticates with the per-user token
 * (~/.gemini-desk-pet/ai-monitor-token), posts to the local Desktop Pet AI monitor,
 * and always exits 0 with `{}` on stdout
 * so it never blocks or slows down the host client even when the pet is closed.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = Number(process.env.PET_AI_MONITOR_PORT) || 17643;
const TIMEOUT_MS = 350;
const TOKEN_FILE =
  process.env.PET_AI_MONITOR_TOKEN_FILE ||
  path.join(os.homedir(), '.gemini-desk-pet', 'ai-monitor-token');
const MONITOR_TOKEN_RE = /^[a-f0-9]{64}$/;

function parseArgs(argv) {
  const out = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq === -1) {
      out[arg.slice(2)] = true;
    } else {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    }
  }
  return out;
}

function readStdin(maxWaitMs = 120) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    const chunks = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8').trim());
    };
    const timer = setTimeout(finish, maxWaitMs);
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}

function postLocal(pathname, payload) {
  let token = '';
  try {
    const value = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    if (MONITOR_TOKEN_RE.test(value)) token = value;
  } catch {
    // Pet not started yet, or this is a pre-token installation. Stay quiet and do not retry.
  }
  if (!token) return Promise.resolve();

  return new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: PORT,
        path: pathname,
        method: 'POST',
        timeout: TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': body.length,
          'X-Pet-Monitor-Token': token,
        },
      },
      (res) => {
        res.resume();
        res.on('end', resolve);
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve();
    });
    req.on('error', () => resolve());
    req.write(body);
    req.end();
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawStdin = await readStdin();
  let stdinJson = {};
  if (rawStdin) {
    try {
      stdinJson = JSON.parse(rawStdin);
    } catch {
      stdinJson = {};
    }
  }

  if (args.quota) {
    const patch = {
      modelId: args.model || 'gemini',
      ...(args['5h'] !== undefined ? { fiveHourRemainingPct: Number(args['5h']) } : {}),
      ...(args.weekly !== undefined ? { weeklyRemainingPct: Number(args.weekly) } : {}),
      ...(args.reset5h ? { resetFiveHour: true } : {}),
      ...(args.resetWeekly ? { resetWeekly: true } : {}),
    };
    await postLocal('/quota', patch);
  } else {
    const payload = {
      ...stdinJson,
      ...(args.source ? { source: args.source } : {}),
      ...(args.event ? { event: args.event } : {}),
      ...(args.state ? { state: args.state } : {}),
      ...(args.model ? { modelName: args.model } : {}),
      ...(args.tool ? { toolName: args.tool } : {}),
      ...(args.detail ? { detail: args.detail } : {}),
    };
    await postLocal('/event', payload);
  }

  // Strictly emit valid empty protojson object for Antigravity hooks.json
  process.stdout.write('{}\n');
}

main().catch(() => {
  process.stdout.write('{}\n');
});
