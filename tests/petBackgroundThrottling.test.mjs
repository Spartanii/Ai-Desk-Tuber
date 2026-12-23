import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const main = new URL('../electron/pet-main.cjs', import.meta.url);
const require = createRequire(main);

// Run the window and preload handlers together without launching the native tray.
function petWindow() {
  const events = [];
  const ipcMain = Object.assign(new EventEmitter(), { handle() {} });
  const ipcRenderer = new EventEmitter();
  let win, api, throttled;
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    mainFrame: { parent: null, url: 'http://127.0.0.1:5179/?mode=pet' },
    setWindowOpenHandler() {},
    getBackgroundThrottling: () => throttled,
    setBackgroundThrottling(value) {
      throttled = value;
      events.push(value ? 'throttle' : 'unthrottle');
    },
    send: (channel, data) => ipcRenderer.emit(channel, {}, data),
  });
  ipcRenderer.send = (channel, ...args) =>
    ipcMain.emit(channel, { sender: contents, senderFrame: contents.mainFrame }, ...args);

  class BrowserWindow extends EventEmitter {
    constructor({ webPreferences }) {
      super();
      win = this;
      throttled = webPreferences.backgroundThrottling;
    }
    webContents = contents;
    isDestroyed() { return false; }
    getBounds() { return { width: 340, height: 460 }; }
    setShape() {}
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    loadURL() {}
    hide() { events.push('hide'); this.emit('hide'); }
    showInactive() { events.push('show'); this.emit('show'); }
  }

  const electron = {
    ipcMain, ipcRenderer, BrowserWindow,
    contextBridge: { exposeInMainWorld: (_, value) => { api = value; } },
    app: {
      on() {}, getPath: () => '.',
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then() {} }),
    },
    Menu: { setApplicationMenu() {} },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 720 } }) },
  };
  const context = {
    __dirname: '.', process: { argv: [], platform: 'linux' },
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {},
    require(id) {
      if (id === 'electron') return electron;
      if (id === 'node:fs') return { readFileSync: () => 'null' };
      if (id === './petInput.cjs') return { ...require(id), createPlatformInput: () => ({}) };
      return require(id);
    },
  };
  runInNewContext(readFileSync(main, 'utf8'), context);
  context.setupIpc();
  context.createPetWindow();
  runInNewContext(readFileSync(new URL('pet-preload.cjs', main), 'utf8'), { require: context.require });
  return { win, api, events, ipcRenderer };
}

test('normal startup shows the window and late events leave destroyed contents alone', () => {
  const { win, events } = petWindow();
  win.emit('ready-to-show');
  win.webContents.isDestroyed = () => true;
  win.emit('hide');
  assert.deepEqual(events, ['show']);
});

test('hide before ready stays hidden, and native events do not repeat throttling', () => {
  const { win, api, events } = petWindow();
  const visible = [];
  api.onMainAction(action => visible.push(action.visible));
  api.setVisible(false);
  win.emit('ready-to-show');
  assert.deepEqual(events, ['throttle', 'hide']);
  api.setVisible(true);
  win.emit('hide');
  win.emit('hide');
  win.emit('show');
  assert.deepEqual(events, ['throttle', 'hide', 'unthrottle', 'show', 'throttle', 'unthrottle']);
  assert.deepEqual(visible, [false, true, false, true]);
});

test('the native playback deadline fires once and ignores cancelled replies', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { api, ipcRenderer } = petWindow();
  const fired = [];
  const cancel = api.schedulePlaybackCheck(() => fired.push('old'), 250);
  cancel();
  api.schedulePlaybackCheck(() => fired.push('next'), 250);
  ipcRenderer.emit('pet:playback-due', {}, 1);
  t.mock.timers.tick(249);
  assert.deepEqual(fired, []);
  t.mock.timers.tick(1);
  assert.deepEqual(fired, ['next']);
  assert.equal(ipcRenderer.listenerCount('pet:playback-due'), 0);
});
