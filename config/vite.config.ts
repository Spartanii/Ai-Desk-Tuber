import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sourceArchive } from './sourceArchive';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { vtsIphoneBridgePlugin } from '../scripts/vtsIphoneBridgePlugin.mjs';
import { petBridgePlugin } from '../server/petBridgePlugin';
import { presenceDevPlugin } from '../server/presenceDevPlugin';
import { agentDriverPlugin } from '../server/agentDriverPlugin';
import { obsBridgePlugin } from '../server/obsBridgePlugin';

// The single-character ZIP omits the duplicate copy of the locked pnpm runtime.
// Keep the stamp in node_modules/.tmp so tracked public/mediapipe/wasm/ stays clean.
function syncMediapipeWasm(): void {
  const srcDir = 'node_modules/@mediapipe/tasks-vision/wasm';
  const dstDir = 'public/mediapipe/wasm';
  const pkgPath = 'node_modules/@mediapipe/tasks-vision/package.json';
  const stampPath = 'node_modules/.tmp/mediapipe-wasm.stamp';
  if (!existsSync(srcDir)) return;

  let version = '';
  try {
    version = String((JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string }).version ?? '');
  } catch {
    version = '';
  }

  const writeStamp = () => {
    if (!version) return;
    const tmp = `${stampPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      mkdirSync(dirname(stampPath), { recursive: true });
      writeFileSync(tmp, `${version}\n`, 'utf8');
      renameSync(tmp, stampPath);
    } catch {
      try { unlinkSync(tmp); } catch { /* ignore */ }
    }
  };

  if (existsSync(dstDir)) {
    const srcFiles = readdirSync(srcDir);
    const sizesMatch = srcFiles.every((name) => {
      const dstFile = join(dstDir, name);
      return existsSync(dstFile) && statSync(dstFile).size === statSync(join(srcDir, name)).size;
    });
    if (sizesMatch) {
      let stampedVersion = '';
      try {
        stampedVersion = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim() : '';
      } catch {
        stampedVersion = '';
      }
      if (version && stampedVersion === version) return;
      const bytesMatch = srcFiles.every((name) => readFileSync(join(srcDir, name)).equals(readFileSync(join(dstDir, name))));
      if (bytesMatch) {
        writeStamp();
        return;
      }
    }
  }

  cpSync(srcDir, dstDir, { recursive: true });
  writeStamp();
}

syncMediapipeWasm();

export default defineConfig({
  base: './',
  define: {
    'import.meta.env.HAS_DEFAULT_MUSIC': JSON.stringify(existsSync('public/bgm/default.m4a')),
    'import.meta.env.HAS_SAR_ART': JSON.stringify(
      existsSync('public/sar-card/city.png') && existsSync('public/sar-card/pose.png')
    ),
  },
  plugins: [
    sourceArchive(),
    react(),
    tailwindcss(),
    vtsIphoneBridgePlugin(),
    petBridgePlugin(),
    obsBridgePlugin(),
    presenceDevPlugin(),
    agentDriverPlugin(),
  ],
  worker: {
    format: 'es',
  },
  server: {
    port: 5179,
    host: "127.0.0.1",
  },
});
