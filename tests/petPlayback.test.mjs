import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentDriverEngine } from '../src/engine/agentDriver.ts';
import { createDefaultParams } from '../src/types/live2d.ts';
import {
  applyPetManualPatch,
  buildPetExpressionTarget,
  switchPetCharacterPose,
} from '../src/bridge/petPlayback.ts';

test('edits between frames build on the pending pose without changing the visible pose', () => {
  const current = Object.freeze({ ...createDefaultParams(), ParamAngleX: 20 });
  const target = buildPetExpressionTarget(current, createDefaultParams(), { ParamMouthForm: 1 });
  const next = buildPetExpressionTarget(current, target, { ParamEyeLSmile: 0.7 });
  const pose = applyPetManualPatch(current, next, { ParamAngleY: -12 });
  assert.equal(pose.ParamAngleX, 0);
  assert.equal(pose.ParamAngleY, -12);
  assert.equal(pose.ParamMouthForm, 1);
  assert.equal(pose.ParamEyeLSmile, 0.7);
});

test('a switch keeps pending edits but resets expression channels from both packs', () => {
  const current = { ...createDefaultParams(), ParamAngleX: 20 };
  const pending = { ...createDefaultParams(), ParamAngleZ: 8, ParamArmR: 0.5, ParamBodyAngleX: 6 };
  const pack = params => ({ expressions: [{ id: 'pose', params }] });
  const pose = switchPetCharacterPose(current, pending, pack({ ParamAngleZ: 8 }), pack({ ParamArmR: 1 }));
  assert.equal(pose.ParamAngleX, 0);
  assert.equal(pose.ParamBodyAngleX, 6);
  assert.equal(pose.ParamAngleZ, 0);
  assert.equal(pose.ParamArmR, 0);
});

function playback(t) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const deadlines = [];
  const engine = new AgentDriverEngine({
    role: 'pet',
    schedulePlaybackCheck(check, ms) {
      deadlines.push(ms);
      const timer = setTimeout(check, ms);
      return () => clearTimeout(timer);
    },
  });
  t.after(() => engine.dispose());
  const events = [];
  t.mock.method(engine, 'sendMessage', msg => events.push([msg.requestId, msg.event]));
  function advance(ms) {
    now += ms;
    t.mock.timers.tick(ms);
  }
  const play = requestId => engine.handleRawServerMessage(JSON.stringify({
    type: 'perform', requestId, mode: 'queue', allowAudio: true, payload: { durationSec: 0.5 },
  }));
  return { engine, play, advance, events, deadlines };
}

test('hidden playback drains in order and waits for audio without rendering', t => {
  const { engine, play, advance, events, deadlines } = playback(t);
  play('first');
  play('second');
  advance(300);
  engine.setFrameLoopSuspended(true);
  advance(200);
  engine.active.audioEl = { paused: false, ended: false, pause() {} };
  advance(500);
  assert.deepEqual(events.at(-1), ['second', 'started']);
  engine.active.audioEl.ended = true;
  advance(100);
  advance(1000);
  assert.deepEqual(deadlines, [200, 500, 100]);
  assert.deepEqual(events, [
    ['first', 'started'], ['second', 'queued'], ['first', 'done'],
    ['second', 'started'], ['second', 'done'],
  ]);
});

test('interrupt, show and dispose retire pending deadlines', t => {
  const { engine, play, advance, events } = playback(t);
  engine.setFrameLoopSuspended(true);
  play('old');
  engine.interrupt('stop');
  advance(300);
  play('current');
  advance(200);
  engine.setFrameLoopSuspended(false);
  advance(500);
  assert.deepEqual(events.at(-1), ['current', 'started']);
  engine.sample(createDefaultParams(), 0.016);
  assert.deepEqual(events.at(-1), ['current', 'done']);
  engine.setFrameLoopSuspended(true);
  play('last');
  engine.dispose();
  advance(1000);
  assert.deepEqual(events.at(-1), ['last', 'started']);
});

test('the first resumed frame applies persistent pose immediately, then edits ease normally', t => {
  const { engine, advance } = playback(t);
  const setAngle = angle => engine.handleRawServerMessage(JSON.stringify({
    type: 'state', payload: { state: 'working', params: { ParamAngleX: angle } },
  }));
  setAngle(25);
  engine.sample(createDefaultParams(), 0.1);
  engine.setFrameLoopSuspended(true);
  advance(1400);
  engine.setFrameLoopSuspended(false);
  const pose = { ...createDefaultParams(), ParamAngleX: -22 };
  engine.sample(pose, 0.001);
  assert.equal(pose.ParamAngleX, 25);
  setAngle(10);
  engine.sample(pose, 0.016);
  assert.ok(pose.ParamAngleX > 10 && pose.ParamAngleX < 25);
});

test('resumed speech follows current viseme and audio level, dropping the old mouth shape', async t => {
  const { engine, advance } = playback(t);
  await engine.startClip({
    requestId: 'voice', allowAudio: true,
    payload: { durationSec: 8, speech: { text: 'a', rate: 0.5 } },
  });
  const pose = createDefaultParams();
  advance(100);
  engine.sample(pose, 0.1);
  assert.ok(pose.ParamMouthOpenY > 0.8);
  engine.setFrameLoopSuspended(true);
  advance(3400);
  engine.setFrameLoopSuspended(false);
  engine.sample(pose, 0.001);
  assert.equal(pose.ParamMouthOpenY, 0);

  // When audio is playing its own clock determines the current viseme.
  engine.setFrameLoopSuspended(true);
  engine.active.audioEl = { currentTime: 0.1, pause() {} };
  engine.active.analyser = { getByteTimeDomainData: buf => buf.fill(200) };
  engine.active.analyserBuf = new Uint8Array(16);
  engine.setFrameLoopSuspended(false);
  engine.sample(pose, 0.001);
  assert.equal(pose.ParamMouthOpenY, 1);
});
