import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  INITIAL_LAYER_VIEW,
  PART_GROUP_ORDER,
  buildPhysicsToggleItems,
  filterAndGroupParts,
  filterLayerView,
  filterParamDefinitionsForCapabilities,
  resolveHead9AxisStatus,
  toggleLayerGroup,
} from '../src/components/studioPanelModel.ts';

const { parts } = JSON.parse(readFileSync(new URL('../public/model/rig.json', import.meta.url), 'utf8'));
const results = ({ filter, query }) => filterAndGroupParts(parts, filter, query, p => p.name).groupedParts;

test('iris matches start open and can be collapsed and reopened without changing the full list', () => {
  const matches = filterLayerView(INITIAL_LAYER_VIEW, 'all', 'iris');
  assert.deepEqual(results(matches).map(g => [g.group, g.items.length]), [['face', 2]]);
  assert.ok(matches.expanded.includes('face'));
  const collapsed = toggleLayerGroup(matches, 'face');
  assert.ok(!collapsed.expanded.includes('face'));
  assert.ok(toggleLayerGroup(collapsed, 'face').expanded.includes('face'));
  assert.deepEqual(filterLayerView(collapsed, 'all', ''), INITIAL_LAYER_VIEW);
});

test('clearing the last of a category and query restores the exact groups open before either filter', () => {
  const original = toggleLayerGroup(toggleLayerGroup(INITIAL_LAYER_VIEW, 'face'), 'hair');
  for (const order of ['query', 'category']) {
    const first = order === 'query' ? ['all', 'iris'] : ['face', ''];
    const filtered = filterLayerView(original, ...first);
    const both = filterLayerView(toggleLayerGroup(filtered, 'face'), 'face', 'iris');
    assert.ok(both.expanded.includes('face'));
    const oneLeft = filterLayerView(toggleLayerGroup(both, 'face'), ...first);
    assert.deepEqual(filterLayerView(oneLeft, 'all', ''), original);
  }
});

test('bulk actions stay in the filtered list, including empty results and equivalent searches', () => {
  const original = toggleLayerGroup(INITIAL_LAYER_VIEW, 'body');
  const face = filterLayerView(original, 'face', '');
  assert.deepEqual(results(face).map(g => g.group), ['head', 'face']);
  const collapsed = { ...face, expanded: [] };
  assert.deepEqual(filterLayerView(collapsed, 'face', '  ').expanded, []);
  assert.deepEqual(filterLayerView(collapsed, 'all', ''), original);
  const expanded = { ...collapsed, expanded: PART_GROUP_ORDER };
  const none = filterLayerView(expanded, 'face', 'absent-part');
  assert.deepEqual(results(none), []);
  assert.deepEqual(filterLayerView(none, 'all', ''), original);
  const iris = toggleLayerGroup(filterLayerView(original, 'all', 'iris'), 'face');
  assert.deepEqual(filterLayerView(iris, 'all', ' IRIS ').expanded, iris.expanded);
});

const NO_CAPABILITIES = {
  ledGlow: false,
  whaleTail: false,
  bust: false,
  starryEyes: false,
  eyeHeart: false,
  pose: false,
  poseB: false,
  head9Axis: false,
};

test('filterParamDefinitionsForCapabilities gates capability-driven params across groups', () => {
  const gatedIds = [
    'ParamCatEarGlow',
    'ParamTailSway',
    'ParamBustX',
    'ParamBustY',
    'ParamEyeStarry',
    'ParamEyeHeart',
    'ParamPose',
    'ParamPoseB',
  ];
  const baseIds = new Set(filterParamDefinitionsForCapabilities(null, NO_CAPABILITIES).map((d) => d.id));
  for (const id of gatedIds) {
    assert.equal(baseIds.has(id), false, `${id} must be hidden when capability is false`);
  }

  const allCaps = {
    ...NO_CAPABILITIES,
    ledGlow: true,
    whaleTail: true,
    bust: true,
    starryEyes: true,
    eyeHeart: true,
    pose: true,
    poseB: true,
  };
  const allIds = new Set(filterParamDefinitionsForCapabilities(null, allCaps).map((d) => d.id));
  for (const id of gatedIds) {
    assert.equal(allIds.has(id), true, `${id} must be shown when capability is true`);
  }

  const eyesOnly = new Set(
    filterParamDefinitionsForCapabilities('eyes', { ...NO_CAPABILITIES, eyeHeart: true }).map((d) => d.id)
  );
  assert.equal(eyesOnly.has('ParamEyeHeart'), true);
  assert.equal(eyesOnly.has('ParamEyeStarry'), false);
  assert.equal(eyesOnly.has('ParamPose'), false);

  const bodyOnly = new Set(
    filterParamDefinitionsForCapabilities('body', { ...NO_CAPABILITIES, pose: true, poseB: true }).map((d) => d.id)
  );
  assert.equal(bodyOnly.has('ParamPose'), true);
  assert.equal(bodyOnly.has('ParamPoseB'), true);
  assert.equal(bodyOnly.has('ParamEyeHeart'), false);
});

test('resolveHead9AxisStatus and buildPhysicsToggleItems reflect user toggle and rig capabilities', () => {
  assert.equal(resolveHead9AxisStatus(false, true), 'off');
  assert.equal(resolveHead9AxisStatus(false, false), 'off');
  assert.equal(resolveHead9AxisStatus(true, true), 'active');
  assert.equal(resolveHead9AxisStatus(true, false), 'fallback');

  const labels = {
    physicsEngine: 'Physics',
    autoBreath: 'Breath',
    autoBlink: 'Blink',
    ledGlow: 'LED',
  };
  assert.deepEqual(
    buildPhysicsToggleItems(NO_CAPABILITIES, labels).map((i) => i.key),
    ['enabled', 'breathEnabled', 'autoBlink']
  );
  assert.deepEqual(
    buildPhysicsToggleItems({ ...NO_CAPABILITIES, ledGlow: true }, labels).map((i) => i.key),
    ['enabled', 'breathEnabled', 'autoBlink', 'ledPulse']
  );
});
