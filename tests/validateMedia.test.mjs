import test from 'node:test';
import assert from 'node:assert/strict';

import { validateMedia } from '../src/hooks/validateMedia.ts';

function fakeAudio() {
  return {
    error: null,
    duration: Number.NaN,
    src: '',
    onerror: null,
    oncanplay: null,
    onloadedmetadata: null,
    removed: false,
    removeAttribute(name) {
      if (name === 'src') this.removed = true;
    },
    load() {},
  };
}

// Drives one probe: `fire` simulates browser events, then any pending 12 s timer elapses.
async function probe(t, fire) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const audio = fakeAudio();
  const result = validateMedia('blob:track', 'audio', () => audio);
  assert.equal(audio.src, 'blob:track');
  fire(audio);
  t.mock.timers.tick(12_000);
  const valid = await result;
  assert.deepEqual(
    [audio.onerror, audio.oncanplay, audio.onloadedmetadata, audio.removed],
    [null, null, null, true]
  );
  return valid;
}

test('accepts clean metadata with a finite duration even if canplay never fires', async (t) => {
  assert.equal(await probe(t, (a) => ((a.duration = 12), a.onloadedmetadata())), true);
});

test('clean metadata is accepted only after the decoder had time to fail', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const audio = fakeAudio();
  let settled = null;
  const result = validateMedia('blob:track', 'audio', () => audio).then((v) => (settled = v));
  audio.duration = 12;
  audio.onloadedmetadata();
  t.mock.timers.tick(1_499);
  await Promise.resolve();
  assert.equal(settled, null);
  t.mock.timers.tick(1);
  assert.equal(await result, true);
});

test('rejects audio whose metadata loads but whose codec then fails to decode', async (t) => {
  const fire = (a) => {
    a.duration = 12;
    a.onloadedmetadata();
    t.mock.timers.tick(200);
    a.error = { code: 3 };
    a.onerror();
  };
  assert.equal(await probe(t, fire), false);
});

test('rejects audio when the error is set without an error event during the grace time', async (t) => {
  const fire = (a) => ((a.duration = 12), a.onloadedmetadata(), (a.error = { code: 4 }));
  assert.equal(await probe(t, fire), false);
});

test('accepts audio on canplay', async (t) => {
  assert.equal(await probe(t, (a) => a.oncanplay()), true);
});

test('rejects audio on media error', async (t) => {
  assert.equal(await probe(t, (a) => ((a.error = { code: 4 }), a.onerror())), false);
});

for (const duration of [0, Number.NaN, Number.POSITIVE_INFINITY]) {
  test(`metadata with duration ${duration} is not proof; the probe times out`, async (t) => {
    assert.equal(await probe(t, (a) => ((a.duration = duration), a.onloadedmetadata())), false);
  });
}

test('metadata with a media error is not proof', async (t) => {
  const fire = (a) => ((a.duration = 12), (a.error = { code: 3 }), a.onloadedmetadata());
  assert.equal(await probe(t, fire), false);
});

test('rejects audio that never loads, only after 12 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let settled = null;
  const result = validateMedia('blob:track', 'audio', fakeAudio).then((v) => (settled = v));
  t.mock.timers.tick(11_999);
  await Promise.resolve();
  assert.equal(settled, null);
  t.mock.timers.tick(1);
  assert.equal(await result, false);
});
