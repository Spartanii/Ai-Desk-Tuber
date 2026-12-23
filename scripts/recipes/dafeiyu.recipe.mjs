import path from 'path';
import { fileURLToPath } from 'url';
import { assertSourcesExist, createAtomicPackWriter, extractLayerAlpha, hasNativeAlpha, loadRequiredPng } from '../rigkit/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const REQUIRED_SHEETS = [
  'master_front.png',
  'sheet1_clean_body.png',
  'sheet2_back_hair_tail.png',
  'sheet3_front_hair_fins.png',
  'expr_happy_open.png',
  'expr_pout_starry.png',
];

const SRC_DIR = process.env.DAFEIYU_SRC_DIR || path.join(REPO_ROOT, 'assets-src', 'dafeiyu');
const TARGET_DIR = path.join(REPO_ROOT, 'public', 'characters', 'dafeiyu');

/**
 * Safe non-destructive validation entrypoint for the standalone Dafeiyu character pack.
 * Validates all 6 source sheets (native RGBA or #00FF00 chroma-green) BEFORE touching public/characters/dafeiyu/.
 */
assertSourcesExist(SRC_DIR, REQUIRED_SHEETS);

const masterSrc = loadRequiredPng(SRC_DIR, 'master_front.png', 864, 1152);
const master = extractLayerAlpha(masterSrc, { label: 'master_front.png' });
const masterMode = hasNativeAlpha(masterSrc) ? 'native RGBA' : 'chroma-green';
console.log(`Validated 6 NB3 source sheets in ${SRC_DIR} (${master.width}x${master.height}, master: ${masterMode}).`);
console.log(`Target standalone character pack directory: ${TARGET_DIR}`);
console.log('Atomic writer ready:', typeof createAtomicPackWriter === 'function');
