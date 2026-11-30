// applog-ui.js - the ☰ → 앱 로그 보기 card (2026-11-29): the app log (applog.js) read back - the newest first, a line
// each (time · 정보/경고/오류 · where · what, ×N for a repeat), a click opens its full text; 로그 폴더 열기 · 복사 (the
// text to paste when asking for help - the user name is already hidden) · 닫기. A 🪶 toast clicked opens it at its
// entry. Same copy in both overlays.
//
// The card is the update window's frame (as 베타 받기 / AI 에이전트 연결): over the game window a third down, clear of
// the overlays, kept above them (keepTop, from main.js raise), its shadow passing the mouse (cardwin.js), sized to
// its whole height (cardsize.js) up to the screen - then the list scrolls; at the overlay's text zoom.
'use strict';
const path = require('path');
const { BrowserWindow, ipcMain, screen, clipboard, shell } = require('electron');
const cardwin = require('./cardwin');
const { clearOf } = require('./dock');

const W = 520;
const SHOW = 200;                     // entries read back

// o: { log (applog.create), title, zoom(), near() -> the game window (DIP) | null, avoid() -> DIP rects,
//      clipboard?, shell? (tests: stand-ins - never the user's own) }
function create(o) {
  const clip = o.clipboard || clipboard;
  const sh = o.shell || shell;
  let win = null;
  let h = 360;
  let through = null;
  let focus = null;
  let entries = [];
  let timer = null;
  const zoom = () => { const z = o.zoom ? Number(o.zoom()) : 1; return z > 0.3 && z < 4 ? z : 1; };
  const alive = () => !!win && !win.isDestroyed();
  function send(extra) {
    if (!alive()) return;
    entries = o.log.recent(SHOW);
    win.webContents.send('applog', { entries, focus, levels: o.log.levels, ...extra });
    focus = null;
  }
  function place() {
    if (!alive()) return;
    const z = zoom();
    if (Math.abs(win.webContents.getZoomFactor() - z) > 0.001) win.webContents.setZoomFactor(z);
    const g = (o.near && o.near()) || screen.getPrimaryDisplay().workArea;
    const a = screen.getDisplayMatching(g).workArea;
    const w = Math.min(Math.round(W * z), a.width - 20);
    const ht = Math.min(Math.round(h * z), a.height - 20);
    const want = { x: Math.round(Math.max(a.x + 10, Math.min(g.x + (g.width - w) / 2, a.x + a.width - w - 10))),
      y: Math.round(Math.max(a.y + 10, Math.min(g.y + Math.max(10, (g.height - ht) / 3), a.y + a.height - ht - 10))), width: w, height: ht };
    win.setBounds(cardwin.toWindow(clearOf(want, o.avoid ? o.avoid() : [], a), z));
  }
  // id: an entry to open and show (a 🪶 toast clicked)
  function open(id) {
    focus = id || null;
    if (alive()) { send(); win.moveTop(); return; }
    const first = cardwin.toWindow({ x: 0, y: 0, width: W, height: h }, 1);
    win = new BrowserWindow({
      width: first.width, height: first.height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, alwaysOnTop: true, title: `${o.title || ''} 앱 로그`.trim(),
      webPreferences: { preload: path.join(__dirname, 'applog-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    through = cardwin.clickThrough(win, { zoom });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadFile(path.join(__dirname, 'applog.html'));
    win.webContents.on('did-finish-load', () => { send(); place(); win.showInactive(); });   // never takes the keyboard by itself
    timer = setInterval(() => send({ quiet: true }), 10000);       // what came in while it is open
    win.on('closed', () => { win = null; through = null; clearInterval(timer); timer = null; });
  }
  function keepTop() {
    if (!alive() || !win.isVisible()) return false;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
    return true;
  }
  ipcMain.on('applog-ui', (e, action, arg) => {
    if (!alive() || e.sender !== win.webContents) return;
    if (action === 'height') { h = Math.max(120, Math.ceil(Number(arg) || 0)); place(); return; }
    if (action === 'hold') { if (through) through.hold(arg); return; }
    if (action === 'copy') { clip.writeText(o.log.text(entries)); win.webContents.send('applog', { copied: true }); return; }
    if (action === 'folder') { o.log.flush(); sh.openPath(o.log.dir); return; }
    if (action === 'close') win.close();
  });
  return { open, keepTop, window: () => win };
}

module.exports = { create, W };
