'use strict';

const { BrowserWindow, screen } = require('electron');
const path = require('node:path');
const { MENU_MARGIN, toCard, toWindow } = require('./shared/cardwin');

// Uses the same measured, click-through tooltip window as the weight widget.
function create({ overlay, title, zoom, under, webPreferences }) {
  const win = new BrowserWindow({ width: 120, height: 40, show: false, frame: false, transparent: true,
    backgroundColor: '#00000000', hasShadow: false, resizable: false, focusable: false, skipTaskbar: true,
    alwaysOnTop: true, title, webPreferences });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  let model, size;
  let ready = false;
  let seq = 0;

  function place() {
    if (win.isDestroyed()) return;
    if (!model || !size || overlay.isDestroyed() || !overlay.isVisible()) { win.hide(); return; }
    const at = overlay.getBounds();
    const z = zoom();
    if (Math.abs(win.webContents.getZoomFactor() - z) > .001) win.webContents.setZoomFactor(z);
    const area = toCard(screen.getDisplayMatching(at).workArea, z, MENU_MARGIN);
    const width = Math.min(area.width, Math.ceil(size.w * z));
    const height = Math.min(area.height, Math.ceil(size.h * z));
    const gap = Math.round(6 * z);
    const left = at.x - width - gap;
    const right = at.x + at.width + gap;
    let x = left >= area.x ? left : right;
    let y = at.y + (at.height - height) / 2;
    if (left < area.x && right + width > area.x + area.width) {
      x = at.x + (at.width - width) / 2;
      const below = at.y + at.height + gap;
      y = below + height <= area.y + area.height ? below : at.y - gap - height;
    }
    x = Math.max(area.x, Math.min(x, area.x + area.width - width));
    y = Math.max(area.y, Math.min(y, area.y + area.height - height));
    win.setBounds(toWindow({ x, y, width, height }, z, MENU_MARGIN));
    if (!win.isVisible()) win.showInactive();
    win.moveTop();
    under();
  }

  function send() {
    if (ready && model && !win.isDestroyed()) {
      win.webContents.send('widget-state', { type: 'tip', model, seq, margin: MENU_MARGIN });
    }
  }

  function show(text) {
    if ((model?.title ?? null) === text) return;
    model = text ? { title: text } : null;
    size = null;
    seq += 1;
    place();
    send();
  }

  win.webContents.once('did-finish-load', () => { ready = true; send(); });
  win.loadFile(path.join(__dirname, 'tip.html'));
  return { show, place, window: () => win, measure(sender, response) {
    if (win.isDestroyed() || sender !== win.webContents || !model || response?.seq !== seq ||
        ![response.w, response.h].every((n) => Number.isInteger(n) && n > 0)) return;
    size = response;
    place();
  } };
}

module.exports = { create };
