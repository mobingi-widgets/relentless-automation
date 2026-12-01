'use strict';

// 웹훅 등록 card (user 2026-12-01). Placed by the dialogs' rule (shared/place.js): the game window's middle, the
// primary monitor's without one or with it minimized. The addresses go to this card only (to edit them); the test
// result comes back as a Korean line without the address.
const { BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const cardwin = require('./shared/cardwin');
const placeLib = require('./shared/place');
const webhook = require('./webhook');

const WIDTH = 560;
const HEIGHT = 380;

// read() -> { hooks }, save(value) (throws a Korean Error), test(hook) -> Promise<{ ok, text }>
function create({ gameRect, webPreferences, scale, read, save, test }) {
  let card = null;
  const send = (payload) => { if (card && !card.isDestroyed()) card.webContents.send('widget-state', payload); };

  function layout() {
    const { l, r, t, b } = cardwin.MARGIN;
    const anchor = gameRect();
    const area = placeLib.areaOf(anchor);
    const zoom = Math.min(scale(), area.width / (WIDTH + l + r), area.height / (HEIGHT + t + b));
    const bounds = placeLib.center(WIDTH * zoom, HEIGHT * zoom, anchor, { pad: Math.ceil(Math.max(l, r, t, b) * zoom) });
    return { zoom, bounds: cardwin.toWindow(bounds, zoom) };
  }

  function place() {
    if (!card || card.isDestroyed()) return;
    const { zoom, bounds } = layout();
    card.webContents.setZoomFactor(zoom);
    card.setBounds(bounds);
  }

  function open() {
    if (card) { card.focus(); return; }
    card = new BrowserWindow({ ...layout().bounds, title: '웹훅 등록', show: false, frame: false, transparent: true,
      backgroundColor: '#00000000', hasShadow: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, webPreferences });
    const win = card;
    cardwin.clickThrough(win, { zoom: () => win.webContents.getZoomFactor() });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => { if (card === win) card = null; });
    win.loadFile(path.join(__dirname, 'webhooks.html')).then(() => {
      if (win.isDestroyed()) return;
      place();
      send({ type: 'webhook-init', hooks: read().hooks, types: webhook.TYPES, max: webhook.MAX_HOOKS });
      win.show();
      win.moveTop();
    }).catch(() => { if (!win.isDestroyed()) win.destroy(); });
  }

  ipcMain.on('webhook', async (event, action, input) => {
    if (!card || card.isDestroyed() || event.sender !== card.webContents) return;
    if (action === 'cancel') card.close();
    if (action === 'save') {
      try { save(webhook.validate(input)); card.close(); }
      catch (error) { send({ type: 'webhook-error', message: error.message }); }
    }
    if (action === 'test') {
      const id = typeof input?.id === 'string' ? input.id : null;
      const hook = { type: input?.type, name: typeof input?.name === 'string' ? input.name.trim() : '', url: typeof input?.url === 'string' ? input.url.trim() : '' };
      if (!webhook.validUrl(hook.type, hook.url)) {
        send({ type: 'webhook-test', id, ok: false, text: '디스코드 웹훅 주소(https://discord.com/api/webhooks/…)를 확인해 주세요.' });
        return;
      }
      const result = await test(hook);
      send({ type: 'webhook-test', id, ...result });
    }
  });

  return { open, place, isOpen: () => !!card && !card.isDestroyed() && card.isVisible(), window: () => card,
    keepTop() { if (card && !card.isDestroyed() && card.isVisible()) card.moveTop(); } };
}

module.exports = { create };
