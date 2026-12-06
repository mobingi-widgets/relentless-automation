// clicard.js - the 커넥터 위치 card (user 2026-12-07): where MabinogiMobile_CLI.exe is, in one card instead of a bare
// file picker. Same copy in every program (src/shared). ☰ → 커넥터 위치 지정… (and the red ⚠ line) opens it.
//   커넥터 위치
//   ● 자동 <path> | 지정 <path> | 찾지 못함 [· 지정 <path> 유지]
//   MabinogiMobile_CLI.exe 또는 게임 폴더
//   [경로 붙여넣기              ] [🔍 찾기]
//   (what is wrong with it, red)
//   [자동 감지]                [닫기] [저장]
// - the box takes the exe or its folder (the exe's name is added); 저장 only for a file that is there and is the CLI
// - 🔍 찾기: the OS's file picker, starting in the picked path's folder, else the one found by itself; its answer goes
//   into the box (저장 keeps it)
// - 자동 감지: the search without the pick, at once (findcli.detect) - found: the pick is dropped; not found: the pick
//   stays ("찾지 못함 · 지정 <path> 유지")
// - inside mobingi-addon only the host's card opens (the add-ons' 커넥터 위치 지정… calls the host's cli.pick())
// A card like the other dialogs: the middle of o.near() (place.js), above the overlays (keepTop), its shadow passing
// the mouse (cardwin.js). It never takes the keyboard by itself; a click in it does.
'use strict';

const { BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const place = require('./place');
const cardwin = require('./cardwin');
const findcli = require('./findcli');

const W = 480;
const EXE = findcli.EXE;
const MSG = { folder: `그 폴더에 ${EXE}가 없습니다`, name: `${EXE} 파일이 아닙니다`, gone: '그 경로가 없습니다' };

// what is in the box -> {} (empty) | { path } (the CLI, there) | { msg } (why not)
function check(text, { stat = fs.statSync } = {}) {
  const t = String(text == null ? '' : text).trim().replace(/^"+|"+$/g, '').trim();
  if (!t) return {};
  if (!path.win32.isAbsolute(t)) return { msg: MSG.gone };
  let st;
  try { st = stat(t); } catch { return { msg: MSG.gone }; }
  if (st.isDirectory()) {
    const f = findcli.exeIn(t);
    try { if (stat(f).isFile()) return { path: f }; } catch { /* not there */ }
    return { msg: MSG.folder };
  }
  if (!findcli.isCli(t)) return { msg: MSG.name };
  return { path: t };
}

// o: { get() -> picked path | null, set(path | null) (keep it - the caller saves and passes it on), near() -> DIP rect
//      | null (place.js), zoom() (optional), title (the window's), detect() (optional - findcli.detect), log(level, msg)
//      (optional), exists(p) (optional), dialog (optional - tests) }
function create(o) {
  const zoom = () => Number(o.zoom && o.zoom()) || 1;
  const detect = o.detect || findcli.detect;
  const exists = o.exists || fs.existsSync;
  const dlg = o.dialog || dialog;
  const log = (level, msg) => { try { if (o.log) o.log(level, msg); } catch { /* the log only */ } };
  let win = null;
  let h = 260;
  let through = null;
  let state = { kind: 'searching' };          // searching | auto { path } | picked { path } | none { kept? }
  let entry = {};                             // check() of the box
  let fill = null;                            // a path the picker put in the box (sent once)
  let changed = false;
  let done = null;                            // { promise, resolve } of this opening
  let busy = false;

  const model = () => ({ state, msg: entry.msg || '', canSave: !!entry.path && !busy, busy, fill });
  function send() {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('clicard', model());
    fill = null;
  }

  // the state line: the pick while it is there, else what the search finds by itself
  async function look() {
    const p = o.get();
    if (p && exists(p)) { state = { kind: 'picked', path: p }; send(); return; }
    busy = true;
    state = { kind: 'searching' };
    send();
    let hit = null;
    try { hit = await detect(); } catch { hit = null; }
    busy = false;
    state = hit ? { kind: 'auto', path: hit } : { kind: 'none' };
    send();
  }

  async function auto() {
    if (busy) return;
    busy = true;
    state = { kind: 'searching' };
    send();
    let hit = null;
    try { hit = await detect(); } catch { hit = null; }
    busy = false;
    const p = o.get();
    if (hit) {
      if (p) { o.set(null); changed = true; log('info', '커넥터 위치: 자동 감지 — 지정 해제'); }
      state = { kind: 'auto', path: hit };
    } else state = p ? { kind: 'none', kept: p } : { kind: 'none' };
    send();
  }

  async function find() {
    if (busy || !win || win.isDestroyed()) return;
    const from = (state.kind === 'picked' || state.kind === 'auto') ? path.win32.dirname(state.path) : (o.get() ? path.win32.dirname(o.get()) : null);
    const options = { title: `${EXE} 선택`, properties: ['openFile'], filters: [{ name: EXE, extensions: ['exe'] }],
      ...(from && exists(from) ? { defaultPath: from } : {}) };
    let r = null;
    try { r = await dlg.showOpenDialog(win, options); } catch { r = null; }
    if (!r || r.canceled || !r.filePaths || !r.filePaths.length || !win || win.isDestroyed()) return;
    fill = r.filePaths[0];
    entry = check(fill);
    send();
  }

  function save() {
    if (busy || !entry.path) return;
    o.set(entry.path);
    changed = true;
    log('info', '커넥터 위치 지정');
    close();
  }

  function placeWin() {
    if (!win || win.isDestroyed()) return;
    const z = zoom();
    if (Math.abs(win.webContents.getZoomFactor() - z) > 0.001) win.webContents.setZoomFactor(z);
    win.setBounds(cardwin.toWindow(place.center(W * z, h * z, o.near), z));
  }

  ipcMain.on('clicard', (e, action, arg) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return;
    if (action === 'height') { h = Math.max(120, Math.ceil(Number(arg) || 0)); placeWin(); return; }
    if (action === 'hold') { if (through) through.hold(arg); return; }
    if (action === 'input') { entry = check(arg); send(); return; }
    if (action === 'find') { find(); return; }
    if (action === 'auto') { auto(); return; }
    if (action === 'save') { save(); return; }
    if (action === 'close') close();
  });

  // -> Promise<{ changed, path }> when the card closes (another open() while it is open: the same one, raised)
  function open() {
    if (win && !win.isDestroyed()) { win.moveTop(); return done.promise; }
    let resolve;
    done = { promise: new Promise((r) => { resolve = r; }) };
    done.resolve = resolve;
    changed = false;
    entry = {};
    fill = null;
    state = { kind: 'searching' };
    const first = cardwin.toWindow({ x: 0, y: 0, width: W, height: h }, 1);
    win = new BrowserWindow({
      width: first.width, height: first.height, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, minimizable: false, maximizable: false, skipTaskbar: true, alwaysOnTop: true, title: `${o.title || ''} 커넥터 위치`.trim(),
      webPreferences: { preload: path.join(__dirname, 'clicard-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    through = cardwin.clickThrough(win, { zoom });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadFile(path.join(__dirname, 'clicard.html'));
    win.webContents.on('did-finish-load', () => { send(); placeWin(); win.showInactive(); look(); });
    const mine = done;
    win.on('closed', () => {
      win = null;
      through = null;
      busy = false;
      mine.resolve({ changed, path: o.get() || null });
    });
    return done.promise;
  }

  function close() { if (win && !win.isDestroyed()) win.close(); }
  const isOpen = () => !!(win && !win.isDestroyed());
  // the overlay raises itself every 2 s; this, right after, keeps the card above it -> whether it is up
  function keepTop() {
    if (!win || win.isDestroyed() || !win.isVisible()) return false;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
    return true;
  }

  return { open, close, isOpen, keepTop, window: () => win };
}

module.exports = { create, check, MSG, W };
