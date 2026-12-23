import test from 'node:test';
import assert from 'node:assert/strict';
import { headDirections, stepHead } from '../src/components/headDirections.ts';
import { createLiveParamStore, LIVE_PARAM_EPS } from '../src/engine/liveParamStore.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

test('live snapshots isolate mutable frames and notify only changed controls', () => {
  const store = createLiveParamStore(createDefaultParams());
  const frame = { ...createDefaultParams(), ParamBreath: 0.4, ParamAngleX: 10 };
  store.syncLive(frame);
  const changes = [];
  store.subscribe('ParamBreath', () => changes.push('breath'));
  store.subscribe('ParamAngleX', () => changes.push('angle'));

  frame.ParamBreath = 0.8;
  frame.ParamAngleX += LIVE_PARAM_EPS / 2;
  frame.ParamMouthOpenY = 0.6;
  assert.equal(store.get('ParamBreath'), 0.4);
  store.syncLive(frame);
  assert.deepEqual(changes, ['breath']);
  assert.equal(store.get('ParamMouthOpenY'), 0.6, 'unmounted controls stay current');

  const invalid = { ParamAngleX: NaN, ParamBreath: Infinity, UnknownKey: 42 };
  store.patch(invalid);
  store.syncLive({ ...frame, ...invalid });
  store.replace({ ...frame, ...invalid });
  assert.equal(store.get('UnknownKey'), undefined);
  assert.equal(store.get('ParamAngleX'), 10);
  assert.equal(store.get('ParamBreath'), 0.8);
  assert.deepEqual(changes, ['breath']);
});

test('duplicate listeners share delivery but unsubscribe independently', () => {
  const store = createLiveParamStore(createDefaultParams());
  const seen = [];
  const read = () => seen.push(store.get('ParamAngleX'));
  const first = store.subscribe('ParamAngleX', read);
  const second = store.subscribe('ParamAngleX', read);
  store.patch({ ParamAngleX: 12 });
  first();
  first();
  assert.equal(store.getSubscriberCount(), 1);
  store.replace(createDefaultParams());
  second();
  store.patch({ ParamAngleX: 24 });
  assert.deepEqual(seen, [12, 0]);
  assert.equal(store.hasSubscribers(), false);
});

test('head pad publishes exact stops and departures once, even within epsilon', () => {
  for (const id of ['ParamAngleX', 'ParamAngleY']) {
    for (const stop of new Set(headDirections.map(direction => direction[id]))) {
      const delta = (stop > 0 ? -1 : 1) * LIVE_PARAM_EPS / 2;
      const frame = { ...createDefaultParams(), [id]: stop + delta };
      const store = createLiveParamStore(frame);
      const seen = [];
      store.subscribe(id, () => seen.push(store.get(id)));
      for (const value of [stop, stop, stop + delta, stop + delta / 2, stop]) {
        frame[id] = value;
        store.syncLive(frame);
      }
      assert.deepEqual(seen, [stop, stop + delta, stop], `${id} at ${stop}°`);
    }
  }
});

test('head pad stops receiving updates while unsubscribed and refreshes on resubscribe', () => {
  const store = createLiveParamStore(createDefaultParams());
  let x = 0;
  const read = () => { x = store.get('ParamAngleX'); };
  let unsubscribe = store.subscribe('ParamAngleX', read);
  const right = () => store.patch(stepHead('ArrowRight', x, 0));
  for (let i = 0; i < 4; i++) right();
  assert.equal(x, 2);

  unsubscribe();
  store.patch({ ParamAngleX: 7 });
  assert.equal(x, 2);
  read();
  unsubscribe = store.subscribe('ParamAngleX', read);
  right();
  assert.equal(x, 7.5);
  unsubscribe();
});
