import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { parsePastedApiKey } from '../src/utils/apiKeyPaste.ts';

const read = (relativePath) => fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');

test('pasted API key normalization trims outer whitespace and rejects empty/multiline/huge clipboard text', () => {
  assert.deepEqual(parsePastedApiKey('  sk-valid_key-123  \n'), { ok: true, value: 'sk-valid_key-123' });
  assert.equal(parsePastedApiKey('').ok, false);
  assert.equal(parsePastedApiKey(' \n\t ').ok, false);
  assert.match(parsePastedApiKey('').message, /剪贴板为空/);
  assert.equal(parsePastedApiKey('sk-line-one\nsk-line-two').ok, false);
  assert.equal(parsePastedApiKey('sk-has space').ok, false);
  assert.equal(parsePastedApiKey('sk-' + 'x'.repeat(600)).ok, false);
  assert.equal(parsePastedApiKey(null).ok, false);
});

test('API Key clipboard paste is explicitly triggered and does not rely on a focusable window', () => {
  const overlay = read('src/components/PetAiOverlay.tsx');
  const petApp = read('src/PetApp.tsx');
  const preload = read('electron/pet-preload.cjs');
  const main = read('electron/pet-main.cjs');
  const bridgeTypes = read('src/types/petBridge.ts');

  assert.match(overlay, /onPasteDeepSeekKey\?: \(\) => Promise<string>/);
  assert.match(overlay, /const handlePasteApiKey = async \(\) =>/);
  assert.match(overlay, /onClick=\{\(\) => void handlePasteApiKey\(\)\}/);
  assert.match(overlay, /type="password"[\s\S]{0,180}readOnly/);
  assert.match(overlay, /parsePastedApiKey\(raw\)/);
  assert.match(petApp, /onPasteDeepSeekKey=\{async \(\) => \{[\s\S]{0,180}window\.petAPI\?\.readClipboardText\?\.\(\)/);
  assert.match(preload, /readClipboardText\(\) \{\s*return ipcRenderer\.invoke\('pet:read-clipboard-text'\);/);
  assert.match(bridgeTypes, /readClipboardText\?: \(\) => Promise<string>/);
  assert.match(
    main,
    /ipcMain\.handle\('pet:read-clipboard-text', \(event\) => \{\s*if \(isQuitting \|\| !isPetSender\(event\)\) return '';[\s\S]{0,120}clipboard\.readText\(\)/
  );
});
