#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function listTestFiles(testsDir = 'tests') {
  return fs
    .readdirSync(testsDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => path.join(testsDir, name));
}

export function buildTasks({ deploy = false, buildAndGates = false, testsDir = 'tests' } = {}) {
  if (deploy && buildAndGates) {
    throw new Error('Cannot combine --deploy and --build-and-gates');
  }
  const shared = [
    { name: 'check:packs', args: ['scripts/check-character-decoupling.mjs'] },
    { name: 'tsc', args: ['node_modules/typescript/bin/tsc', '--noEmit'] },
    { name: 'vite-build', args: ['node_modules/vite/bin/vite.js', 'build', '--config', 'config/vite.config.ts'] },
  ];
  if (deploy) return shared;
  const gates = [
    ...shared,
    { name: 'check-perf-budget', args: ['scripts/check-perf-budget.mjs'] },
    { name: 'check-physics', args: ['scripts/qa/check-physics.mjs'] },
  ];
  if (buildAndGates) return gates;
  const testFiles = listTestFiles(testsDir);
  return [
    ...gates,
    { name: 'tests', args: ['--test', ...testFiles] },
  ];
}

function runTask(task) {
  const startedAt = performance.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, task.args, {
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));
    child.on('error', (err) => {
      resolve({
        name: task.name,
        code: 1,
        elapsedSec: (performance.now() - startedAt) / 1000,
        output: String(err instanceof Error ? err.stack || err.message : err),
      });
    });
    child.on('close', (code, signal) => {
      resolve({
        name: task.name,
        code: code ?? (signal ? 1 : 0),
        elapsedSec: (performance.now() - startedAt) / 1000,
        output: Buffer.concat(chunks).toString('utf8'),
      });
    });
  });
}

async function main() {
  const args = process.argv.slice(2);
  const deploy = args.includes('--deploy');
  const buildAndGates = args.includes('--build-and-gates');
  const unknown = args.filter((a) => a !== '--deploy' && a !== '--build-and-gates');
  if (unknown.length > 0) {
    console.error(`[ci-run] Unknown argument(s): ${unknown.join(', ')}`);
    process.exit(1);
  }

  const tasks = buildTasks({ deploy, buildAndGates });
  const totalStart = performance.now();
  const results = await Promise.all(
    tasks.map(async (task) => {
      const res = await runTask(task);
      const status = res.code === 0 ? 'PASS' : `FAIL (exit ${res.code})`;
      console.log(`[ci-run] ${res.name}: ${status} (${res.elapsedSec.toFixed(2)}s)`);
      if (res.code !== 0 && res.output.trim()) {
        process.stderr.write(`\n--- ${res.name} output ---\n${res.output.trimEnd()}\n--- end ${res.name} ---\n\n`);
      }
      return res;
    }),
  );

  const failed = results.filter((r) => r.code !== 0);
  const totalSec = (performance.now() - totalStart) / 1000;
  console.log(`[ci-run] total=${totalSec.toFixed(2)}s passed=${results.length - failed.length}/${results.length}`);
  if (failed.length > 0) {
    process.exit(1);
  }
}

const isDirectEntry =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  main().catch((err) => {
    console.error(`[ci-run] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
