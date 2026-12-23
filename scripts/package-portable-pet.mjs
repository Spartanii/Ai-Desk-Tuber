#!/usr/bin/env node
/**
 * Package a 100% standalone, pure-offline, zero-Node-required Windows portable
 * Desktop Pet bundle using the locally installed Electron runtime + prebuilt `dist/`.
 *
 * Output default: D:\AIDeskTuber\原画\00_Gemini\GeminiDeskPet
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PROJECT_DIR = path.resolve(process.env.PET_PROJECT_DIR || path.dirname(PROJECT_ROOT));
const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const ELECTRON_SRC_DIR = path.join(PROJECT_ROOT, 'electron');

const outArg = process.argv.find((a) => a.startsWith('--out='));
const OUT_DIR = outArg
  ? path.resolve(outArg.slice('--out='.length))
  : path.resolve(process.env.PET_OUT_DIR || 'D:/AIDeskTuber/原画/00_Gemini/GeminiDeskPet');

const KEEP_CHARACTERS = new Set(['gemini-front', 'gemini-tea']);

const require = createRequire(import.meta.url);
const electronExePath = require('electron');
const electronDistDir = path.dirname(electronExePath);

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('Missing dist/index.html. Run `pnpm.cmd run build` first.');
  process.exit(1);
}

function copyFiltered(src, dest, filterFn) {
  fs.cpSync(src, dest, {
    recursive: true,
    force: true,
    filter: filterFn,
  });
}

console.log(`[package] Target portable folder: ${OUT_DIR}`);

// Clean previous app payload while keeping user data untouched
const resourcesAppDir = path.join(OUT_DIR, 'resources', 'app');
fs.mkdirSync(OUT_DIR, { recursive: true });

// 1. Copy Electron runtime binaries (skip default_app.asar; skip already-present runtime files if app is open)
const targetExe = path.join(OUT_DIR, 'GeminiDeskPet.exe');
const runtimeAlreadyInstalled = fs.existsSync(targetExe);
copyFiltered(electronDistDir, OUT_DIR, (src) => {
  const base = path.basename(src);
  if (base === 'default_app.asar') return false;
  if (runtimeAlreadyInstalled) {
    if (base === 'electron.exe') return false;
    const rel = path.relative(electronDistDir, src);
    if (rel && fs.existsSync(path.join(OUT_DIR, rel)) && !fs.statSync(src).isDirectory()) {
      return false;
    }
  }
  return true;
});

// Rename electron.exe -> GeminiDeskPet.exe on fresh install
const copiedElectronExe = path.join(OUT_DIR, 'electron.exe');
if (!runtimeAlreadyInstalled && fs.existsSync(copiedElectronExe)) {
  fs.renameSync(copiedElectronExe, targetExe);
}

// 2. Prepare resources/app (avoid deleting locked native node_modules/koffi if pet is running)
fs.mkdirSync(resourcesAppDir, { recursive: true });

// 2a. Copy electron/*.cjs & tray-icon.png
copyFiltered(ELECTRON_SRC_DIR, path.join(resourcesAppDir, 'electron'));

// 2b. Replace dist/ cleanly while keeping only gemini-front & gemini-tea
const targetDistDir = path.join(resourcesAppDir, 'dist');
if (fs.existsSync(targetDistDir)) {
  fs.rmSync(targetDistDir, { recursive: true, force: true });
}
const distCharsRoot = path.join(DIST_DIR, 'characters');
copyFiltered(DIST_DIR, targetDistDir, (src) => {
  const rel = path.relative(distCharsRoot, src);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    const topDir = rel.split(path.sep)[0];
    if (!KEEP_CHARACTERS.has(topDir)) return false;
  }
  return true;
});

// 2c. Copy koffi native module (skip if already present so running pet doesn't lock koffi.node)
const targetKoffiDir = path.join(resourcesAppDir, 'node_modules', 'koffi');
if (!fs.existsSync(path.join(targetKoffiDir, 'package.json'))) {
  try {
    const koffiPkg = require.resolve('koffi/package.json');
    const koffiRoot = path.dirname(koffiPkg);
    copyFiltered(koffiRoot, targetKoffiDir);
  } catch {
    console.warn('[package] koffi not found; continuing without optional Win32 FFI.');
  }
}

// 2d. Copy hook helper scripts for Antigravity & Gemini CLI
const appScriptsDir = path.join(resourcesAppDir, 'scripts');
fs.mkdirSync(appScriptsDir, { recursive: true });
for (const scriptName of [
  'ai-monitor-hook.mjs',
  'ai-monitor-hooks.example.json',
  'install-ai-monitor-hooks.mjs',
  'petStaticServer.cjs',
]) {
  const src = path.join(__dirname, scriptName);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(appScriptsDir, scriptName));
  }
}

// 2e. Write standalone-entry.cjs that serves bundled dist/ on 127.0.0.1:0 and boots pet-main.cjs
const standaloneEntry = `'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const DIST_DIR = path.join(__dirname, 'dist');
const CHARACTER_ID = 'gemini-front';

const { createPetStaticHandler } = require('./scripts/petStaticServer.cjs');
const PACK_IDS = ${JSON.stringify([...KEEP_CHARACTERS])};
const PROJECT_DIR = ${JSON.stringify(PROJECT_DIR)};

const server = http.createServer(createPetStaticHandler(DIST_DIR));

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const origin = \`http://127.0.0.1:\${addr.port}\`;
  const url = \`\${origin}/?mode=pet&packs=\${encodeURIComponent(PACK_IDS.join(','))}&character=\${encodeURIComponent(CHARACTER_ID)}\`;

  process.argv.push(\`--url=\${url}\`, \`--origin=\${origin}\`, \`--character=\${CHARACTER_ID}\`);
  process.argv.push('--project-dir=' + PROJECT_DIR);
  const { app } = require('electron');
  app.on('will-quit', () => {
    try {
      server.close();
    } catch {
      // ignore
    }
  });
  require('./electron/pet-main.cjs');
});
`;

fs.writeFileSync(path.join(resourcesAppDir, 'standalone-entry.cjs'), standaloneEntry, 'utf8');
fs.writeFileSync(
  path.join(resourcesAppDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'gemini-desk-pet',
      version: '1.4.0',
      private: true,
      main: 'standalone-entry.cjs',
    },
    null,
    2
  )}\n`,
  'utf8'
);

// 3. Write a convenient README & 1-click hook installer batch inside OUT_DIR
const installHooksBat = `@echo off
chcp 65001 >nul
echo 正在为 Antigravity 与 Gemini CLI 安装 0-Token 本地状态监控钩子...
node "%~dp0resources\\app\\scripts\\install-ai-monitor-hooks.mjs" --hook-script="%~dp0resources\\app\\scripts\\ai-monitor-hook.mjs"
echo.
pause
`;
fs.writeFileSync(path.join(OUT_DIR, '安装AI监控联动(可选).bat'), installHooksBat, 'utf8');

const uninstallHooksBat = `@echo off
chcp 65001 >nul
node "%~dp0resources\\app\\scripts\\install-ai-monitor-hooks.mjs" --uninstall
echo.
pause
`;
fs.writeFileSync(path.join(OUT_DIR, '卸载AI监控联动.bat'), uninstallHooksBat, 'utf8');

console.log(`[package] Done! Launch directly via: ${targetExe}`);
