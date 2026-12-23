import test from 'node:test';
import assert from 'node:assert/strict';
import { observeLiveControl } from '../src/components/liveControlVisibility.ts';

test('controls stay live without IntersectionObserver', () => {
  const events = [];
  observeLiveControl({}, live => events.push(live));
  assert.deepEqual(events, [true]);
});

test('offscreen controls stay live while focused and detach cleanly', t => {
  const observed = new Set();
  const observers = [];
  const previous = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(notify) { observers.push(notify); }
    observe(node) { observed.add(node); }
    unobserve(node) { observed.delete(node); }
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.IntersectionObserver;
    else globalThis.IntersectionObserver = previous;
  });

  const control = (...children) => Object.assign(new EventTarget(), {
    ownerDocument: { activeElement: children[0] ?? null },
    contains: node => children.includes(node),
  });
  const second = {};
  const pad = control({}, second);
  const slider = control();
  const padEvents = [], sliderEvents = [];
  const stopPad = observeLiveControl(pad, live => padEvents.push(live));
  const stopSlider = observeLiveControl(slider, live => sliderEvents.push(live));
  const scroll = (target, isIntersecting) => observers[0]([{ target, isIntersecting }]);
  assert.equal(observers.length, 1);
  assert.equal(observed.size, 2);
  assert.deepEqual(padEvents, [true], 'focus predates attachment');

  scroll(pad, true);
  scroll(pad, false);
  pad.dispatchEvent(Object.assign(new Event('focusout'), { relatedTarget: second }));
  pad.dispatchEvent(new Event('focusin'));
  assert.deepEqual(padEvents, [true], 'moving between buttons keeps both axes live');
  pad.dispatchEvent(new Event('focusout'));
  stopPad();
  pad.dispatchEvent(new Event('focusin'));
  scroll(pad, true);
  assert.deepEqual(padEvents, [true, false]);

  scroll(slider, true);
  scroll(slider, false);
  slider.dispatchEvent(new Event('focusin'));
  stopSlider();
  slider.dispatchEvent(new Event('focusout'));
  assert.deepEqual(sliderEvents, [true, false, true]);
  assert.equal(observed.size, 0);
});
