'use strict';

const { BrowserWindow, screen } = require('electron');
const path = require('node:path');
const { scenarioBounds } = require('./placement');

const WIDTH = 100;

async function create({ overlay, name, title, webPreferences, under }) {
  // Share the overlay height so Windows' minimum window height cannot shift the label's center.
  const win = new BrowserWindow({ width: WIDTH, height: overlay.getBounds().height, minWidth: 1, minHeight: 1, show: false, frame: false, transparent: true,
    backgroundColor: '#00000000', hasShadow: false, resizable: false, focusable: false, skipTaskbar: true,
    alwaysOnTop: true, title, webPreferences: { ...webPreferences, backgroundThrottling: false } });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadFile(path.join(__dirname, 'scenario.html'));

  let lastSide;
  function place(side, zoom) {
    if (win.isDestroyed()) return;
    if (overlay.isDestroyed() || !overlay.isVisible()) { win.hide(); return; }
    const widget = overlay.getBounds();
    const area = screen.getDisplayMatching(widget).workArea;
    const target = scenarioBounds({ area, widget, side, maxWidth: WIDTH, zoom });
    if (!target) { win.hide(); return; }
    const before = win.getBounds();
    if (Math.abs(win.webContents.getZoomFactor() - zoom) > .001) win.webContents.setZoomFactor(zoom);
    if (Object.keys(target).some((key) => target[key] !== before[key])) win.setBounds(target);
    if (side !== lastSide) {
      lastSide = side;
      win.webContents.send('widget-state', { type: 'scenario-side', side });
    }
    if (!win.isVisible()) {
      win.showInactive();
      under();
    }
  }

  win.webContents.send('widget-state', { type: 'scenario-name', name });
  return { place, window: () => win, publish(message) {
    if (!win.isDestroyed()) win.webContents.send('widget-state', message);
  }, setDim(dim) {
    if (!win.isDestroyed()) win.setOpacity(dim);
  } };
}

module.exports = { create };
