// offscreen.js - the README demos (MANGHO_DEMO / MOBINGI_WIDGET_DEMO) put nothing on the user's screen (user 2026-11-29:
// the overlay, the tooltip, the toasts, the update window and the notice were real windows at fixed places on it while
// a demo ran). Installed first thing in main.js for a demo only: every BrowserWindow anyone makes from then on - the
// program's and the shared modules' - renders offscreen, at the screen's own pixel density (README pictures as sharp as
// a capture on the screen), and is never shown: show / showInactive / hide set a pretend state that isVisible() answers
// (and 'show' / 'hide' are emitted), so the program goes on as it would; focus / moveTop and the like do nothing. No
// tray icon either. A native window that shows anyway is hidden at once and said on stderr. Same copy in both overlays.
// (test/lib/page-app does the same for the test suites.)
'use strict';
const Module = require('module');

const NEVER = ['focus', 'maximize', 'restore', 'setFullScreen', 'flashFrame', 'moveTop', 'blurWebView'];

function install() {
  const electron = require('electron');
  const real = electron.BrowserWindow;
  const nativeVisible = (w) => { try { return !w.isDestroyed() && real.prototype.isVisible.call(w); } catch { return false; } };
  function pretend(win, shown) {
    if (win.__demoPretend) return;       // (its own mark: a test harness underneath may have set up its own)
    win.__demoPretend = true;
    const set = (on) => {
      if (win.isDestroyed()) return;
      const was = shown;
      shown = on;
      if (on && !was) win.emit('show');
      if (!on && was) win.emit('hide');
    };
    win.show = () => set(true);
    win.showInactive = () => set(true);
    win.hide = () => set(false);
    win.isVisible = () => shown && !win.isDestroyed();
    for (const m of NEVER) win[m] = () => {};
  }
  const scale = () => { try { return electron.screen.getPrimaryDisplay().scaleFactor || 1; } catch { return 1; } };
  // (named BrowserWindow: Electron's getAllWindows / fromWebContents keep only windows whose class has that name)
  const Offscreen = { BrowserWindow: class extends real {
    constructor(opts = {}) {
      const wp = opts.webPreferences || {};
      // one asking for offscreen already keeps what it asked: it sizes its own pixels (ctxmenu.shot draws the menu at
      // zoom x the screen's scale - at the screen's density on top of that it came out 1.5 times too large)
      super({ ...opts, show: false, webPreferences: { ...wp, offscreen: wp.offscreen ? wp.offscreen : { deviceScaleFactor: scale() } } });
      pretend(this, opts.show !== false);
    }
  } }.BrowserWindow;
  // no icon in the notification area: a stand-in that takes every call
  class Tray {
    constructor() { this.destroyed = false; }
    on() { return this; }
    once() { return this; }
    removeAllListeners() { return this; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
  }
  for (const m of ['setImage', 'setToolTip', 'setContextMenu', 'popUpContextMenu', 'setTitle', 'displayBalloon', 'closeContextMenu']) Tray.prototype[m] = () => {};
  const swapped = new Proxy(electron, { get: (t, k) => (k === 'BrowserWindow' ? Offscreen : k === 'Tray' ? Tray : Reflect.get(t, k)) });
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'electron' ? swapped : load.call(this, request, ...rest); };
  // a window made some other way, and every native window all the time: none ever stays on the screen
  electron.app.on('browser-window-created', (_e, win) => { if (!(win instanceof Offscreen)) pretend(win, false); });
  setInterval(() => {
    for (const w of real.getAllWindows()) {
      if (!nativeVisible(w)) continue;
      process.stderr.write(`offscreen: a window reached the screen (${w.getTitle() || '?'}) - hidden\n`);
      try { real.prototype.hide.call(w); } catch { /* gone */ }
    }
  }, 100).unref();
  return { Offscreen };
}

module.exports = { install };
