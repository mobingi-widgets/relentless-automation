// dock.js - drag the overlay by its ☰ to dock it on the game window (user, 2026-11-27).
// The overlays in this workspace share this design; each program carries its own copy
// (they are independent programs). Main process only.
//
// While dragging, the overlay follows the pointer and a click-through guide window over
// the game (guide.html) shows:
//   - edge lines 8 DIP inside the left, right, top and bottom edges - the one it is docked on lit; it moves on a
//     4-DIP grid (see "The position" below for docking),
//   - the margin (a ruler) and the middle line it would flip at,
//   - a live label: "위에 붙음 · 여백 24px · 가로 63% (가운데)".
// It goes exactly where it is dropped - over another overlay too (user 2026-11-30: some keep them overlapped on
// purpose, or play in a small game window). The programs know nothing of each other: no shared registry, no
// pushing aside, no stopping short of a neighbour - what overlays share belongs to mobingi-addon only. No game-UI
// areas are kept out either (user 2026-11-27: they would need updating with every game patch). The result is kept
// relative to the game window (align + dx, fy or fyb), so it follows the window.
//
// The area (user 2026-11-27): the window is the area the user set - its place, width and
// height (areaRect) - and does not move or grow with its content. The content sticks to the
// area's top (valign 'top', fy = the top edge) or bottom ('bottom', fyb = the bottom edge) and
// scrolls when it does not fit; empty parts let clicks through (hitpoll.js). The side it sticks
// to: the snapped edge; else the nearer one by the area's middle - in the middle third, or for an
// area taller than half the game window, it keeps its side (no jump for a small move).
// Nothing here takes keyboard focus (the guide is never focusable).
//
// Letting go, and Esc (user 2026-12-01: a drag went on after the mouse was let go - the release came over the game,
// run as administrator, and never reached the overlay's window). With opts.keys (dragkeys.js - the program's tracker
// reads the left button and Esc from Windows during a drag) every drag here - moving, the width bar, the height bar -
// ends when the button is up, wherever the pointer is, and Esc cancels it: the overlay back where it was, the width /
// height as they were. Without a word from the tracker (none, or it stopped answering) a move ends on its own after
// STILL_MS without the pointer moving (dropped where it is). A press again on the overlay ends it too (the page's own).
// The catcher (user 2026-12-01 - measured: Windows gives a normal program no key state while the game, run as
// administrator, is in front, so the keys above say nothing there): while anything is dragged, a nearly see-through
// window (dragcatcher-preload.js) covers the display, just under the overlay - wherever the pointer is let go, the
// release lands on it and ends the drag; a press on it drops too; it takes the focus for the drag only, so Esc
// cancels. It is destroyed when the drag ends or is cancelled (never left up: a see-through window that takes the
// mouse would eat the game's clicks - the 1.5.0 menu wall), and after CATCHER_MAX_MS at the latest.
// The focus back (opts.refocus { start(), back() -> Promise }): the program notes at the start whether the game was in
// front, and at the end - the catcher still holding the focus, passing the mouse already - asks its tracker to put
// the game in front again (Windows lets a process the foreground program started do that); the catcher goes when
// that is done, REFOCUS_MS at the most.
//
// The position (user 2026-12-01): the overlay is docked on ONE edge of the game window - dock 'top' | 'bottom' |
// 'left' | 'right', m = its margin from that edge (DIP) - or on none (dock null, "자유": a first place, an old
// setting). Each axis is kept by what it hangs on, so it shrinks toward that (잠금 때 작게 / 매우 작게):
//   - across: docked left / right -> that edge + m; else its middle at cx (a fraction of the game window's width)
//   - up-down: docked top / bottom -> that edge + m; else valign + fy | fyb as before
// Dragging: free, it docks on an edge line it comes within SNAP of (a corner: the nearer one). Docked, dragging
// away from the edge sets the margin and along it moves it; its middle past the game window's middle line = docked
// on the opposite edge (the margin measured from there); pushed SNAP past the end of its edge = docked on the edge
// beside it (margin GAP). No way back to free - none is needed: across, top / bottom shrink to the middle as free does.
// The guide shows the margin (a ruler) and the middle line it would cross. A setting without dock (dock
// undefined - an old one, or a program that has not moved to it) is placed as before by align + dx: migrate()
// turns it into the same rectangle once.
'use strict';

const electron = require('electron');

const { BrowserWindow, app } = electron;
const fs = require('fs');
const path = require('path');

const SNAP = 20;          // DIP: this close to a snap line -> on it
const GAP = 8;            // DIP: a snapped edge keeps this gap
const GRID = 4;           // DIP: free placement grid
const CATCHER_MAX_MS = 60000;   // a catcher left up this long (it never should be): the drag ends, the catcher goes
const REFOCUS_MS = 300;   // the catcher waits this long at most for the game to be put in front again
const STILL_MS = 10000;   // no word of the button and no movement this long: the drag is dropped where it is
const KEYS_FRESH_MS = 1500;   // a key report older than this is no word (the tracker reports twice a second anyway)

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// The area on the game window g (DIP rect) from the settings a = { align, dx (DIP), width (CSS
// px), valign, fy | fyb, maxH (CSS px; null = to the game window's far edge) } at this zoom ->
// { x, y, w, h } (DIP) + css (its height in CSS px) + room (CSS px from the anchored edge to the
// far one, less 4). Until 1.6.1 / 1.4.5 the window was only as tall as its content, from fy down;
// those settings give the same picture here (valign 'top').
// With a.dock set (the position, 2026-12-01) x and the anchored edge come from dock + m, or cx / fy | fyb.
function areaRect(g, a, zoom) {
  const w = Math.round(a.width * zoom);
  const docked = a.dock !== undefined;
  const m = Number.isFinite(a.m) ? a.m : GAP;
  let x;
  if (!docked) x = a.align === 'left' ? Math.round(g.x + a.dx) : Math.round(g.x + g.width - w - a.dx);
  else if (a.dock === 'left') x = Math.round(g.x + m);
  else if (a.dock === 'right') x = Math.round(g.x + g.width - w - m);
  else x = Math.round(clamp(g.x + (Number.isFinite(a.cx) ? a.cx : 0.5) * g.width - w / 2, g.x, g.x + g.width - w));
  const up = docked && (a.dock === 'top' || a.dock === 'bottom') ? a.dock === 'bottom' : a.valign === 'bottom';
  let edge;
  if (docked && a.dock === 'top') edge = Math.round(g.y + m);
  else if (docked && a.dock === 'bottom') edge = Math.round(g.y + g.height - m);
  else edge = Math.round(g.y + clamp(up ? a.fyb ?? 1 : a.fy ?? 0, 0, 1) * g.height);
  const room = Math.max(40, Math.floor((up ? edge - g.y : g.y + g.height - edge) / zoom) - 4);
  const css = a.maxH ? Math.min(a.maxH, room) : room;
  const h = Math.min(Math.round(css * zoom), Math.round(g.height));
  const y = Math.round(clamp(up ? edge - h : edge, g.y, g.y + g.height - h));
  return { x, y, w, h, css, room };
}

// -> what the overlay hangs on across: 'left' | 'right' (docked there) | 'center' (top / bottom / free). An old
// setting (no dock): its align side, as it was placed.
function hpos(a) {
  if (a.dock === undefined) return a.align === 'left' ? 'left' : 'right';
  return a.dock === 'left' || a.dock === 'right' ? a.dock : 'center';
}

// An old setting (align + dx + valign + fy | fyb) -> the position fields giving the same rectangle on the game
// window g at this zoom (the user's own - not a shrunk one): on the old snap line (dx GAP) -> docked on that side;
// else free, its middle where it is; free across and at the top / bottom snap line -> docked there.
function migrate(a, g, zoom) {
  const old = { ...a, dock: undefined };
  const r = areaRect(g, old, zoom);
  const out = { align: a.align === 'left' ? 'left' : 'right', valign: a.valign === 'bottom' ? 'bottom' : 'top', fy: a.fy, fyb: a.fyb,
    cx: (r.x + r.w / 2 - g.x) / g.width };
  if (Number.isFinite(a.dx) && a.dx <= GAP + 0.5) return { ...out, dock: out.align, m: a.dx };
  if (out.valign === 'top' && Math.abs(r.y - (g.y + GAP)) < 1) return { ...out, dock: 'top', m: GAP };
  if (out.valign === 'bottom' && Math.abs(r.y + r.h - (g.y + g.height - GAP)) < 1) return { ...out, dock: 'bottom', m: GAP };
  return { ...out, dock: null, m: null };
}

function create(opts) {
  // opts: { win, name, title, gameRect() -> DIP rect | null, appMode() -> bool, valign() -> the
  //         side the content sticks to now, onState(state) (to the page), onDrop(result),
  //         cursor() (optional, tests), keys (dragkeys.js - the button / Esc during a drag; optional),
  //         onCancel() (after Esc put it back where it was: the program puts itself right; optional),
  //         refocus { start(), back() -> Promise } (the game in front again after a drag; optional) }
  const { win, name, title } = opts;
  // the shared registry of before (until 2026-11-30): this program's own old entry goes, once; the folder stays
  // (another program's may still be there - an old one ignores entries older than 15 s anyway)
  try { fs.unlinkSync(path.join(app.getPath('appData'), 'mabimo-overlays', `${name}.json`)); } catch { /* none */ }
  let drag = null;
  let timer = null;
  let guide = null;
  let guideReady = false;
  let lastSent = '';

  // ------------------------------------------------------------- the drag
  // r (DIP rect) docked on d (or null) -> the setting: dock + m, cx, and the old fields kept meaningful too (align =
  // the side menus and tooltips open from, dx, fy / fyb, valign)
  function describe(r, g, d) {
    const cx = clamp((r.x + r.w / 2 - g.x) / g.width, 0, 1);
    const align = d === 'left' || d === 'right' ? d : (cx < 0.5 ? 'left' : 'right');
    const dx = align === 'left' ? r.x - g.x : g.x + g.width - (r.x + r.w);
    const fy = clamp((r.y - g.y) / g.height, 0, 1);
    const fyb = clamp((r.y + r.h - g.y) / g.height, 0, 1);
    const now = (opts.valign && opts.valign()) === 'bottom' ? 'bottom' : 'top';
    let valign = now;
    if (d === 'top' || d === 'bottom') valign = d;
    else if (r.h <= g.height / 2) {
      const mid = (r.y + r.h / 2 - g.y) / g.height;
      if (mid < 1 / 3) valign = 'top';
      else if (mid > 2 / 3) valign = 'bottom';
    }
    const m = d === 'left' ? r.x - g.x : d === 'right' ? g.x + g.width - (r.x + r.w)
      : d === 'top' ? r.y - g.y : d === 'bottom' ? g.y + g.height - (r.y + r.h) : null;
    return { dock: d || null, m: m === null ? null : Math.round(m), cx, align, dx: Math.round(dx), fy, valign, fyb };
  }

  // the pointer's spot (x, y = the window's top-left it asks for) and the edge docked on so far -> where it goes
  // and on what (the position, 2026-12-01 - see the head of this file)
  const MAGNET = 6;           // DIP: a margin up to GAP + this is GAP (the edge line)
  function settle(x, y, w, h, g, d) {
    const x1 = g.x + g.width - w;
    const y1 = g.y + g.height - Math.min(h, g.height);
    const was = d;
    if (!d) {
      // free: the nearest edge line it comes within SNAP of (or past)
      const room = [['left', x - (g.x + GAP)], ['right', g.x + g.width - GAP - (x + w)], ['top', y - (g.y + GAP)], ['bottom', g.y + g.height - GAP - (y + h)]];
      const near = room.filter(([, v]) => v <= SNAP).sort((p, q) => p[1] - q[1])[0];
      if (near) d = near[0];
    } else if (d === 'top' || d === 'bottom') {
      if (x < g.x - SNAP) d = 'left';                    // pushed past the end of its edge: the edge beside it
      else if (x > x1 + SNAP) d = 'right';
    } else if (y < g.y - SNAP) d = 'top';
    else if (y > y1 + SNAP) d = 'bottom';
    const grid = (v, o) => o + Math.round((v - o) / GRID) * GRID;
    x = clamp(grid(x, g.x), g.x, x1);
    y = clamp(grid(y, g.y), g.y, y1);
    // never inside the edge line; near it = on it; just docked (from free, or pushed onto the edge beside) = on it
    const sideways = d !== was && !!d && (!was || ((was === 'top' || was === 'bottom') !== (d === 'top' || d === 'bottom')));
    const margin = (v) => (sideways || v <= GAP + MAGNET ? GAP : v);
    if (d === 'top' || d === 'bottom') {
      // its middle past the game window's middle: the opposite edge (not for one about as tall as the game window -
      // it has no room to move, its middle is always past)
      if (h < g.height - 2 * GAP && y + h / 2 > g.y + g.height / 2 !== (d === 'bottom')) d = d === 'top' ? 'bottom' : 'top';
      if (d === 'top') y = g.y + margin(y - g.y);
      else y = g.y + g.height - h - margin(g.y + g.height - (y + h));
      y = clamp(y, g.y, y1);
    } else if (d === 'left' || d === 'right') {
      if (w < g.width - 2 * GAP && x + w / 2 > g.x + g.width / 2 !== (d === 'right')) d = d === 'left' ? 'right' : 'left';
      if (d === 'left') x = g.x + margin(x - g.x);
      else x = g.x + g.width - w - margin(g.x + g.width - (x + w));
      x = clamp(x, g.x, x1);
    }
    return { x, y, d: d || null, snapped: sideways };
  }

  // Moved with setBounds at the size taken when the drag began: setPosition over and over
  // on a scaled display (150%) lets the size creep by rounding - 264x260 became 276x277.
  function moveTo(x, y) {
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: drag.w, height: drag.h });
  }

  // the button and Esc as the tracker last read them (dragkeys.js) -> 'up' | 'esc' | null (still down, or no word).
  // 'up' only once this drag (d) was seen down: if Windows cannot read the button (the game in front, run as
  // administrator) the tracker says "up" all along - that must not end every drag at once; the page's own release
  // and the STILL_MS rule are left then
  const keysSay = (d) => {
    const k = opts.keys && opts.keys.state();
    if (!k || Date.now() - k.at > KEYS_FRESH_MS) return null;
    if (k.lb) d.sawDown = true;
    if (!d.sawDown) return null;                 // (Esc too: a tracker that cannot read the keys says nothing here)
    return k.esc ? 'esc' : !k.lb ? 'up' : null;
  };
  const fresh = () => { const k = opts.keys && opts.keys.state(); return !!k && Date.now() - k.at <= KEYS_FRESH_MS; };

  function step() {
    if (!drag || !win || win.isDestroyed()) return;
    const p = (drag.cursor || opts.cursor)();
    if (!drag.ending) {
      const say = keysSay(drag);
      if (say === 'esc') { cancel(); return; }
      if (say === 'up') { end(); return; }                   // let go (over the game too)
      if (p.x !== drag.px || p.y !== drag.py) { drag.px = p.x; drag.py = p.y; drag.still = Date.now(); }
      else if ((!fresh() || !drag.sawDown) && Date.now() - drag.still > (opts.stillMs || STILL_MS)) { end(); return; }    // no (usable) word, not moving: dropped
    }
    let x = p.x - drag.ox;
    let y = p.y - drag.oy;
    const g = opts.appMode() ? null : opts.gameRect();
    if (!g) { moveTo(x, y); return; }
    const w = drag.w;
    const h = drag.h;
    const s = settle(x, y, w, h, g, drag.dock);
    drag.dock = s.d;
    // just docked onto an edge line: the pointer holds the overlay where it landed (no jump back on the next move)
    if (s.snapped) { drag.ox += x - s.x; drag.oy += y - s.y; }
    ({ x, y } = s);
    moveTo(x, y);
    const r = { x, y, w, h };
    const d = describe(r, g, s.d);
    const pct = (v) => `${Math.round(v * 100)}%`;
    const up = d.valign === 'bottom';
    const across = s.d === 'left' || s.d === 'right';
    const parts = [{ top: '위에 붙음', bottom: '아래에 붙음', left: '왼쪽에 붙음', right: '오른쪽에 붙음' }[s.d] || '자유'];
    if (s.d) parts.push(`여백 ${d.m}px`);
    if (!across) parts.push(`가로 ${pct(d.cx)} (가운데)`);
    if (s.d !== 'top' && s.d !== 'bottom') parts.push(up ? `아래 끝 ${pct(d.fyb)}` : `세로 ${pct(d.fy)}`, `${up ? '위로' : '아래로'} 펼침`);
    parts.push('Esc 취소');
    const text = parts.join(' · ');
    const bx = x - g.x;
    const by = y - g.y;
    // the margin (a ruler from the docked edge to the overlay, through its middle) and the middle line it flips at
    let ruler = null;
    let mid = null;
    if (s.d) {
      const t = `여백 ${d.m}px`;
      if (s.d === 'top') ruler = { x1: bx + w / 2, y1: 0, x2: bx + w / 2, y2: by, text: t };
      else if (s.d === 'bottom') ruler = { x1: bx + w / 2, y1: by + h, x2: bx + w / 2, y2: g.height, text: t };
      else if (s.d === 'left') ruler = { x1: 0, y1: by + h / 2, x2: bx, y2: by + h / 2, text: t };
      else ruler = { x1: bx + w, y1: by + h / 2, x2: g.width, y2: by + h / 2, text: t };
      mid = across ? { v: true, at: g.width / 2, hot: Math.abs(bx + w / 2 - g.width / 2) < 24 }
        : { v: false, at: g.height / 2, hot: Math.abs(by + h / 2 - g.height / 2) < 24 };
    }
    const model = {
      w: g.width, h: g.height,
      zones: [],                              // (guide.js draws what is in it - nothing kept out any more)
      lines: [{ v: true, at: GAP, on: s.d === 'left' }, { v: true, at: g.width - GAP, on: s.d === 'right' },
        { v: false, at: GAP, on: s.d === 'top' }, { v: false, at: g.height - GAP, on: s.d === 'bottom' }],
      box: { x: bx, y: by, w, h, anchor: d.valign },     // anchor: the edge the content sticks to
      ruler, mid,
      label: { text, bad: false },
    };
    const key = JSON.stringify(model);
    if (key !== lastSent && guide && guideReady) { lastSent = key; guide.webContents.send('guide', model); }
    opts.onState({ on: true, blocked: false, label: text });
  }

  function start(testCursor) {
    if (drag || !win || win.isDestroyed()) return;
    const c = (testCursor || opts.cursor)();
    const b = win.getBounds();
    const now = opts.dock ? opts.dock() : undefined;           // docked on now (undefined: an old setting - free here)
    drag = { ox: c.x - b.x, oy: c.y - b.y, w: b.width, h: b.height, cursor: testCursor || null, from: { ...b },
      px: c.x, py: c.y, still: Date.now(), ending: false,
      dock: now === 'top' || now === 'bottom' || now === 'left' || now === 'right' ? now : null };
    if (opts.keys) opts.keys.start();
    win.setIgnoreMouseEvents(false);
    const g = opts.appMode() ? null : opts.gameRect();
    if (g && guide && guideReady) {
      lastSent = '';
      guide.setBounds({ x: Math.round(g.x), y: Math.round(g.y), width: Math.round(g.width), height: Math.round(g.height) });
      if (!guide.isVisible()) guide.showInactive();
      guide.setAlwaysOnTop(true, 'screen-saver');
      guide.moveTop();
      guide.setOpacity(1);
      win.moveTop();                          // the overlay stays above its guide
    }
    opts.onState({ on: true, blocked: false, label: '' });
    openCatcher(c, () => end(), () => cancel());
    win.moveTop();                            // the overlay above its catcher
    timer = setInterval(step, 16);
    step();
  }

  function end() {
    if (!drag) return null;
    drag.ending = true;                       // (its last step only places it - no key check, no ending again)
    step();
    clearInterval(timer);
    timer = null;
    if (opts.keys) opts.keys.stop();
    closeCatcher();
    const size = { width: drag.w, height: drag.h };
    const docked = drag.dock;
    drag = null;
    if (guide && !guide.isDestroyed()) guide.setOpacity(0);
    let result;
    const b = { ...win.getBounds(), ...size };
    const g = opts.appMode() ? null : opts.gameRect();
    if (!g) {
      result = { appPos: { x: b.x, y: b.y } };
    } else {
      const r = { x: b.x, y: b.y, w: b.width, h: b.height };      // where it was dropped, overlapping or not
      result = { ...describe(r, g, docked), dropped: { x: b.x, y: b.y, w: b.width, h: b.height } };
    }
    opts.onState({ on: false, blocked: false, label: '' });
    opts.onDrop(result);
    return result;
  }

  // Esc: back where it was before the drag, nothing saved (opts.onCancel lets the program put itself right again)
  function cancel() {
    if (!drag) return;
    clearInterval(timer);
    timer = null;
    const from = drag.from;
    drag = null;
    if (opts.keys) opts.keys.stop();
    closeCatcher();
    if (guide && !guide.isDestroyed()) guide.setOpacity(0);
    if (win && !win.isDestroyed()) win.setBounds(from);
    opts.onState({ on: false, blocked: false, label: '' });
    if (opts.onCancel) opts.onCancel();
  }

  // ------------------------------------------------------------- the catcher (see the head of this file)
  let catcher = null;
  let catcherT = null;
  let onCatch = null;                         // { up(), esc() } of the drag it is for
  const ipc = electron.ipcMain;
  if (ipc) {
    ipc.on('dock-catcher', (e, kind) => {
      if (!catcher || catcher.isDestroyed() || e.sender !== catcher.webContents || !onCatch) return;   // (another program's - in mobingi-addon)
      const h = onCatch;
      if (kind === 'esc') h.esc(); else h.up();          // let go / a press: dropped there
    });
  }
  function openCatcher(at, up, esc) {
    closeCatcher();
    if (opts.refocus) { try { opts.refocus.start(); } catch { /* the program's */ } }
    const scr = electron.screen;
    if (!ipc || !scr) return;                 // (no Electron screen / ipc: the tests' stand-ins)
    let area;
    try { area = scr.getDisplayNearestPoint(at).bounds; } catch { return; }
    try {
      catcher = new BrowserWindow({
        x: area.x, y: area.y, width: area.width, height: area.height, show: false, frame: false, transparent: true,
        backgroundColor: '#00000000', hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false,
        skipTaskbar: true, alwaysOnTop: true, title: 'drag catcher',
        webPreferences: { preload: path.join(__dirname, 'dragcatcher-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
    } catch { catcher = null; return; }
    onCatch = { up, esc };
    catcher.setAlwaysOnTop(true, 'screen-saver');
    // 1 % black: Windows sends the clicks of a fully see-through pixel through - this one takes them
    catcher.loadURL('data:text/html,<!doctype html><html><body style="margin:0;height:100vh;background:rgba(0,0,0,0.01);cursor:grabbing"></body></html>');
    catcher.once('ready-to-show', () => {
      if (!catcher || catcher.isDestroyed()) return;
      catcher.show();                         // focused: Esc reaches it (given back when it goes)
      if (win && !win.isDestroyed()) win.moveTop();
    });
    clearTimeout(catcherT);
    catcherT = setTimeout(() => { if (onCatch) onCatch.up(); closeCatcher(); }, CATCHER_MAX_MS);
  }
  function closeCatcher() {
    clearTimeout(catcherT);
    catcherT = null;
    onCatch = null;
    const c = catcher;
    catcher = null;
    if (!c || c.isDestroyed()) return;
    try { c.setIgnoreMouseEvents(true); } catch { /* going anyway */ }     // (clicks pass from now on)
    const gone = () => { try { if (!c.isDestroyed()) c.destroy(); } catch { /* gone */ } };
    if (!opts.refocus) { gone(); return; }
    // the game back in front while this still has the focus, then it goes
    let asked;
    try { asked = opts.refocus.back(); } catch { asked = null; }
    Promise.race([Promise.resolve(asked), new Promise((r) => setTimeout(r, REFOCUS_MS))]).then(gone, gone);
  }

  function createGuide() {
    guide = new BrowserWindow({
      width: 200, height: 200, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
      hasShadow: false, resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
      title: `${title} 위치 안내`,
      webPreferences: { preload: path.join(__dirname, 'guide-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    guide.setIgnoreMouseEvents(true);
    guide.setAlwaysOnTop(true, 'screen-saver');
    guide.loadFile(path.join(__dirname, 'guide.html'));
    guide.webContents.on('did-finish-load', () => {
      guide.setOpacity(0);                    // shown once, then only made (in)visible by opacity
      guide.showInactive();
      guideReady = true;
    });
  }
  createGuide();

  // ------------------------------------------------------------- width bar
  // The thin bar on the edge away from the anchored side (user 2026-11-27): while it is
  // dragged that edge moves with the cursor. side = the edge being dragged ('left' | 'right').
  // The width (CSS px, the page's own unit) changes by the cursor's way from where it was
  // pressed, in 4-px steps, within [min, max] (another overlay beside it does not stop it - 2026-11-30).
  // onWidth(css, done) applies it. (Until 1.6.1 / 1.4.3 the edge jumped to the cursor itself: a
  // press a few px inside the bar shrank the overlay 2-6 px, and the bar slid away from a
  // double-click.)
  let wdrag = null;
  let wtimer = null;
  function widthStart({ side, zoom, min, max, base, onWidth }) {
    const b = win.getBounds();
    const anchor = side === 'left' ? b.x + b.width : b.x;
    const room = Infinity;
    const from = Number.isFinite(base) ? base : Math.round(b.width / zoom);
    wdrag = { side, zoom, min, max, onWidth, anchor, room, from, x0: opts.cursor().x, last: from };
    if (opts.keys) opts.keys.start();
    openCatcher(opts.cursor(), () => widthEnd(), () => widthCancel());
    clearInterval(wtimer);
    wtimer = setInterval(() => widthStep(false), 16);
  }
  function widthStep(done) {
    if (!wdrag || !win || win.isDestroyed()) return;
    const d = wdrag;
    if (!done) {
      const say = keysSay(d);
      if (say === 'up') { widthEnd(); return; }
      if (say === 'esc') { widthCancel(); return; }
    }
    const moved = (d.side === 'left' ? d.x0 - opts.cursor().x : opts.cursor().x - d.x0) / d.zoom;   // CSS px, + = wider
    const steps = Math.round(moved / GRID);
    let css = d.from;                                    // not moved (a click, a double-click): unchanged
    if (steps) {
      const top = Math.floor(Math.min(d.max, d.room / d.zoom) / GRID) * GRID;        // on the grid too
      css = clamp(d.from + steps * GRID, d.min, Math.max(d.min, top));
    }
    if (css !== d.last || done) { d.last = css; d.onWidth(css, done); }
  }
  function widthEnd() {
    if (!wdrag) return;
    clearInterval(wtimer);
    widthStep(true);
    wdrag = null;
    if (opts.keys) opts.keys.stop();
    closeCatcher();
  }
  function widthCancel() {                    // Esc: back to the width it had (saved as it was)
    if (!wdrag) return;
    const d = wdrag;
    clearInterval(wtimer);
    wdrag = null;
    if (opts.keys) opts.keys.stop();
    closeCatcher();
    d.onWidth(d.from, true);
  }

  // ------------------------------------------------------------ height bar
  // The area's height (user 2026-11-27), by the cursor's way from the press, followed here: with
  // the area growing upward its top moves with the cursor, so the page cannot measure the drag.
  // up = the bar is on the area's top (drag up = taller). Not moved (under 2 DIP) = a click:
  // onHeight(base, true, false), nothing to save.
  let hdrag = null;
  let htimer = null;
  function heightStart({ up, zoom, base, min, max, onHeight }) {
    const top = Math.max(min, max);
    hdrag = { up, zoom, base, min, top, onHeight, y0: opts.cursor().y, moved: false, last: base };
    if (opts.keys) opts.keys.start();
    openCatcher(opts.cursor(), () => heightEnd(), () => heightCancel());
    clearInterval(htimer);
    htimer = setInterval(() => heightStep(false), 16);
  }
  function heightStep(done) {
    if (!hdrag) return;
    const d = hdrag;
    if (!done) {
      const say = keysSay(d);
      if (say === 'up') { heightEnd(); return; }
      if (say === 'esc') { heightCancel(); return; }
    }
    const dy = opts.cursor().y - d.y0;
    if (Math.abs(dy) >= 2) d.moved = true;
    const css = d.moved ? Math.round(clamp(d.base + (d.up ? -dy : dy) / d.zoom, d.min, Math.max(d.min, d.top))) : d.base;
    if (css !== d.last || done) { d.last = css; d.onHeight(css, done, d.moved); }
  }
  function heightEnd() {
    if (!hdrag) return;
    clearInterval(htimer);
    heightStep(true);
    hdrag = null;
    if (opts.keys) opts.keys.stop();
    closeCatcher();
  }
  function heightCancel() {                   // Esc: back to the height it had - as a click (not moved, nothing saved)
    if (!hdrag) return;
    const d = hdrag;
    clearInterval(htimer);
    hdrag = null;
    if (opts.keys) opts.keys.stop();
    closeCatcher();
    d.onHeight(d.base, true, false);
  }

  return { start, end, cancel, active: () => !!drag, guideWindow: () => guide, catcherWindow: () => catcher,
    widthStart, widthEnd, widthActive: () => !!wdrag, heightStart, heightEnd, heightActive: () => !!hdrag };
}

// A dialog of ours (the update window, the notice) clear of this program's overlay (user report 2026-11-27,
// 1.9.2 / 1.6.2: it went under it). want = where it would go ({ x, y, width, height }, DIP),
// avoid = rectangles to keep clear of (this program's own - the programs know nothing of each other since
// 2026-11-30; it re-raises its overlay, so a dialog stays out from under it by its place, not a z-order fight), area =
// the work area. -> want when it overlaps none; else the nearest spot beside one of them (left,
// right, above, below, GAP apart) inside the area that overlaps none; else want (nothing fits).
function clearOf(want, avoid, area) {
  const list = (avoid || []).filter((a) => a && a.width > 0 && a.height > 0);
  const hits = (r) => list.some((a) => r.x < a.x + a.width && a.x < r.x + r.width && r.y < a.y + a.height && a.y < r.y + r.height);
  const inside = (r) => r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height;
  if (!hits(want)) return want;
  const spots = [];
  for (const a of list) {
    spots.push({ ...want, x: a.x - GAP - want.width }, { ...want, x: a.x + a.width + GAP },
      { ...want, y: a.y - GAP - want.height }, { ...want, y: a.y + a.height + GAP });
  }
  const free = spots.map((r) => ({ ...r, x: Math.round(r.x), y: Math.round(r.y) })).filter((r) => inside(r) && !hits(r));
  if (!free.length) return want;
  const far = (r) => Math.hypot(r.x - want.x, r.y - want.y);
  return free.sort((p, q) => far(p) - far(q))[0];
}

module.exports = { create, areaRect, hpos, migrate, clearOf, GAP, SNAP };
