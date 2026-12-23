import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  BACK_NODE_ID,
  DEAD_ZONE_R,
  buildLayerLayout,
  clampCenter,
  wrapAngleRad,
} from '../src/radialMenuGeometry.ts';

const require = createRequire(import.meta.url);
const { buildRadialMenuTree } = require('../electron/petRadialMenu.cjs');

const baseTrayState = {
  visible: true,
  characterVisible: true,
  alwaysOnTop: true,
  taskbarLean: false,
  clickThroughLocked: false,
  captureProtected: false,
  characterId: 'current-pack',
  transform: null,
  expressions: [],
  activeExpressionId: 'default',
  autoLeisureActive: true,
  webcamActive: false,
  audioActive: false,
};

function buildTree(overrides = {}) {
  return buildRadialMenuTree({
    trayState: { ...baseTrayState, ...(overrides.trayState || {}) },
    aiMonitor: null,
    demoTourActive: false,
    petPrefs: { hydrationReminderEnabled: false, systemGuardEnabled: true },
    openAtLogin: false,
    captureProtectionAvailable: false,
    hasLastNetworkReport: false,
    ...overrides,
  });
}

function node(nodes, id) {
  return nodes.find((item) => item.id === id);
}

test('radial geometry: root compass slots and fallback evenly spaced angles', () => {
  const slots = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const raw = slots.map((slot) => ({ id: slot, label: slot, icon: slot, kind: 'action', slot }));
  const layout = buildLayerLayout(raw, null);
  const degrees = layout.anglesRad.map((a) => Math.round((a * 180) / Math.PI));
  assert.deepEqual(degrees, [-90, -45, 0, 45, 90, 135, 180, -135]);
  assert.equal(layout.nodes, raw);

  const unslotted = ['a', 'b', 'c', 'd'].map((id) => ({ id, label: id, icon: id, kind: 'action' }));
  const even = buildLayerLayout(unslotted, null);
  const evenDegrees = even.anglesRad.map((a) => Math.round((a * 180) / Math.PI));
  assert.deepEqual(evenDegrees, [-90, 0, 90, 180]);
});

test('radial geometry: submenu back wedge is at the opposite angle and never overlaps an option', () => {
  const raw = ['alpha', 'beta', 'gamma'].map((id) => ({ id, label: id, icon: id, kind: 'action' }));
  const entryAngle = Math.PI / 2;
  const layout = buildLayerLayout(raw, entryAngle + Math.PI);
  assert.equal(layout.nodes.length, 4);
  assert.equal(layout.nodes[0].id, BACK_NODE_ID);
  assert.equal(layout.nodes[0].kind, 'submenu');
  assert.deepEqual(layout.nodes.slice(1), raw);
  // Entry was +90° (S); the return wedge must sit at -90° (N).
  assert.ok(Math.abs(layout.anglesRad[0] + Math.PI / 2) < 1e-9);
  const step = (2 * Math.PI) / 4;
  for (let i = 1; i < layout.anglesRad.length; i++) {
    const delta = wrapAngleRad(layout.anglesRad[i] - layout.anglesRad[i - 1]);
    assert.ok(Math.abs(delta - step) < 1e-9, `unexpected wedge gap at ${i}`);
  }
  const ids = layout.nodes.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('radial geometry: centers are clamped to comfortable screen margins and angles wrap correctly', () => {
  assert.equal(DEAD_ZONE_R, 38);
  assert.deepEqual(clampCenter(-200, -200, 1920, 1080), { cx: 176, cy: 176 });
  assert.deepEqual(clampCenter(3000, 3000, 1920, 1080), { cx: 1744, cy: 904 });
  assert.deepEqual(clampCenter(50, 50, 200, 100), { cx: 100, cy: 50 });
  assert.ok(Math.abs(wrapAngleRad(-Math.PI) - Math.PI) < 1e-9);
  assert.ok(Math.abs(wrapAngleRad((3 * Math.PI) / 2) + Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(wrapAngleRad(Math.PI / 4) - Math.PI / 4) < 1e-9);
});

test('radial menu tree exposes the single 8-sector compass, all actions, toggles and submenus', () => {
  const tree = buildTree();
  assert.deepEqual(tree.map((item) => item.slot), ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']);
  assert.deepEqual(tree.map((item) => item.id), [
    'cat:pose', 'cat:ai', 'cat:tools', 'cat:launch', 'cat:system', 'cat:guard', 'cat:window', 'cat:media',
  ]);
  assert.ok(tree.every((item) => item.kind === 'submenu' && Array.isArray(item.children)));
  assert.deepEqual(node(node(tree, 'cat:system').children, 'sys:quit').danger, true);
  assert.equal(node(node(tree, 'cat:tools').children, 'tool:copy-net-report').disabled, true);
  assert.equal(node(node(tree, 'cat:media').children, 'media:calibrate').disabled, true);
});

test('radial pose sector follows dynamic transform metadata without hardcoded character IDs', () => {
  const withoutTransform = node(buildTree(), 'cat:pose').children.map((item) => item.id);
  assert.deepEqual(withoutTransform, ['pose:taskbar-lean', 'pose:toggle-char-visible', 'pose:reset-bounds']);

  const withTransform = node(
    buildTree({ trayState: { transform: { target: 'target-pack', label: '坐下喝茶', icon: '☕' } } }),
    'cat:pose'
  ).children;
  assert.equal(withTransform[0].id, 'pose:transform');
  assert.equal(withTransform[0].label, '坐下喝茶');
  assert.equal(withTransform[0].icon, '☕');
  assert.equal(node(buildTree({ trayState: { transform: { target: '', label: 'x' } } }), 'cat:pose').children[0].id, 'pose:taskbar-lean');
});

test('radial AI sector reflects live monitor flags and frees submenu actions only when wired', () => {
  const unavailableAi = node(buildTree(), 'cat:ai').children;
  assert.equal(unavailableAi.find((item) => item.id === 'ai:toggle-enabled').disabled, true);
  assert.equal(unavailableAi.find((item) => item.id === 'ai:refresh-quotas').disabled, true);
  assert.equal(unavailableAi.find((item) => item.id === 'ai:rotate-token').disabled, true);

  const snapshot = { enabled: false, bottlesVisible: true };
  const aiMonitor = { getSnapshot: () => snapshot };
  const wiredAi = node(buildTree({ aiMonitor }), 'cat:ai').children;
  assert.equal(wiredAi.find((item) => item.id === 'ai:toggle-enabled').checked, false);
  assert.equal(wiredAi.find((item) => item.id === 'ai:toggle-bottles').checked, true);
  assert.equal(wiredAi.find((item) => item.id === 'ai:refresh-quotas').disabled, false);
  assert.equal(wiredAi.find((item) => item.id === 'ai:rotate-token').disabled, false);
  assert.match(wiredAi.find((item) => item.id === 'ai:rotate-token').shortLabel, /轮换/);
  assert.equal(wiredAi.find((item) => item.id === 'submenu:ai-test').children.length, 9);
  assert.equal(wiredAi.find((item) => item.id === 'submenu:ai-reset').children.length, 2);

  const touring = node(buildTree({ aiMonitor, demoTourActive: true }), 'cat:ai').children.find((item) => item.id === 'submenu:ai-test');
  assert.equal(touring.disabled, false);
  assert.equal(touring.children.find((item) => item.id === 'test:tour').checked, true);
  assert.match(touring.children.find((item) => item.id === 'test:tour').label, /停止/);
});

test('radial window and guard sectors mirror conditional capabilities and preference toggles', () => {
  const bare = buildTree();
  assert.equal(node(bare, 'cat:window').children.some((item) => item.id === 'win:capture-protect'), false);
  assert.equal(node(bare, 'cat:guard').children.find((item) => item.id === 'guard:hydration').checked, false);
  assert.equal(node(bare, 'cat:guard').children.find((item) => item.id === 'guard:sys-load').checked, true);

  const protectedWindow = node(
    buildTree({
      captureProtectionAvailable: true,
      trayState: { captureProtected: true, webcamActive: true, audioActive: true },
      petPrefs: { hydrationReminderEnabled: true, systemGuardEnabled: false },
    }),
    'cat:window'
  ).children;
  const capture = protectedWindow.find((item) => item.id === 'win:capture-protect');
  assert.ok(capture);
  assert.equal(capture.checked, true);
  assert.equal(node(buildTree({ trayState: { webcamActive: true } }), 'cat:media').children.find((item) => item.id === 'media:calibrate').disabled, false);
});

test('radial dispatch wires manual token rotation to the main-process handler', async () => {
  const fs = await import('node:fs');
  const source = fs.readFileSync(new URL('../electron/pet-main.cjs', import.meta.url), 'utf8');
  assert.match(source, /case 'ai:rotate-token':\s*rotateLocalMonitorToken\(\);/);
  assert.match(source, /function rotateLocalMonitorToken\(\)/);
});
