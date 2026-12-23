#!/usr/bin/env node
/**
 * Standalone local Desktop Pet launcher for LangCore Live2D Studio (default: gemini-front).
 * Serves the prebuilt `dist/` bundle on an ephemeral loopback port (127.0.0.1:0) and spawns
 * Electron's transparent frameless desktop pet window (`electron/pet-main.cjs`).
 * Automatically exits and closes the static server when the pet is closed from the tray/menu.
 *
 * Usage:
 *   node scripts/launch-desktop-pet.mjs [--character=gemini-front]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const ELECTRON_ENTRY = path.join(PROJECT_ROOT, 'electron', 'pet-main.cjs');

const charArg = process.argv.find((a) => a.startsWith('--character='));
const CHARACTER_ID = charArg ? charArg.slice('--character='.length) : 'gemini-front';
const projectDirArg = process.argv.find((a) => a.startsWith('--project-dir='));
const PROJECT_DIR = path.resolve(
  projectDirArg
    ? projectDirArg.slice('--project-dir='.length)
    : process.env.PET_PROJECT_DIR || path.dirname(PROJECT_ROOT)
);

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('Missing dist/index.html. Run `pnpm run build` first.');
  process.exit(1);
}

const require = createRequire(import.meta.url);
const { createPetStaticHandler } = require('./petStaticServer.cjs');
let electronBin;
try {
  electronBin = require('electron');
} catch {
  console.error('Electron is not installed. Run `pnpm install` in langcore-live2d-studio first.');
  process.exit(1);
}

const server = http.createServer(createPetStaticHandler(DIST_DIR));

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const origin = `http://127.0.0.1:${addr.port}`;
  const petUrl = `${origin}/?mode=pet&character=${encodeURIComponent(CHARACTER_ID)}&char=${encodeURIComponent(CHARACTER_ID)}`;

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(
    electronBin,
    [
      ELECTRON_ENTRY,
      `--url=${petUrl}`,
      `--origin=${origin}`,
      `--character=${CHARACTER_ID}`,
      `--project-dir=${PROJECT_DIR}`,
    ],
    {
      cwd: PROJECT_ROOT,
      env,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: false,
    }
  );

  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (text.trim()) process.stderr.write(text);
  });

  const shutdown = (code = 0) => {
    server.close(() => process.exit(code));
    setTimeout(() => process.exit(code), 1500).unref();
  };

  child.on('exit', (code) => shutdown(code ?? 0));
  child.on('error', (err) => {
    console.error('[gemini-pet] failed to start Electron:', err.message);
    shutdown(1);
  });

  process.on('SIGINT', () => {
    if (!child.killed) child.kill();
    shutdown(0);
  });
  process.on('SIGTERM', () => {
    if (!child.killed) child.kill();
    shutdown(0);
  });
});
