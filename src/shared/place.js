// place.js - where a dialog / card opens (user 2026-12-01, one rule for every program's dialogs):
// - P1 the game window found (and not minimized): the middle of the game window, across and down
// - P2 no game window, or it is minimized: the middle of the primary monitor's work area (not the game's last place)
// - P3 a dialog opened from another dialog: the middle of that dialog (where the request came from - the caller
//   passes that window's rect as the anchor)
// Only kept inside the work area of the anchor's monitor (pad px from its edges); never moved aside for the overlays
// (dock.js clearOf is for the overlays' own drags, not for dialogs). Same copy in every program (src/shared).
'use strict';

const { BrowserWindow, dialog, screen } = require('electron');

// -> the rect if it is a usable DIP rect, else null
function rectOrNull(r) {
  return r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0 ? r : null;
}

// anchor: a rect | () => rect | null (a throw = null)
function anchorOf(anchor) {
  let r = anchor;
  if (typeof anchor === 'function') { try { r = anchor(); } catch { r = null; } }
  return rectOrNull(r);
}

// -> the work area a dialog anchored there opens in (the anchor's monitor; none: the primary one)
function areaOf(anchor, scr = screen) {
  const g = anchorOf(anchor);
  return (g ? scr.getDisplayMatching(g) : scr.getPrimaryDisplay()).workArea;
}

// -> { x, y, width, height } (DIP, whole px): a width x height box centred on the anchor (P1 / P3) or on the primary
// monitor's work area (no anchor: P2), its size limited to that work area less pad on each side, kept inside it
function center(width, height, anchor, { pad = 10, scr = screen } = {}) {
  const g = anchorOf(anchor);
  const a = areaOf(g, scr);
  const c = g || a;
  const w = Math.max(1, Math.min(Math.round(width), a.width - 2 * pad));
  const h = Math.max(1, Math.min(Math.round(height), a.height - 2 * pad));
  const x = Math.round(Math.max(a.x + pad, Math.min(c.x + (c.width - w) / 2, a.x + a.width - w - pad)));
  const y = Math.round(Math.max(a.y + pad, Math.min(c.y + (c.height - h) / 2, a.y + a.height - h - pad)));
  return { x, y, width: w, height: h };
}

// -> the game window's rect for a dialog: only while it is there and not minimized (P1), else null (P2). game: the
// tracker's last report { found, minimized, rect } (screen px) - toDip: that rect -> DIP
function gameAnchor(game, toDip) {
  if (!game || !game.found || game.minimized || !Array.isArray(game.rect)) return null;
  const [x, y, w, h] = game.rect;
  if (!(w > 0 && h > 0)) return null;
  try { return rectOrNull(toDip({ x, y, width: w, height: h })); } catch { return null; }
}

// an error box (the OS's own) over the anchor: Windows centres a message box on its owner - a tiny window left
// invisible in the middle of the anchor; none: the OS's place (the primary monitor). Blocks like showErrorBox.
function errorBox(title, text, anchor) {
  const g = anchorOf(anchor);
  if (!g) { dialog.showErrorBox(title, text); return; }
  const at = center(2, 2, g, { pad: 0 });
  let owner = null;
  try {
    owner = new BrowserWindow({ ...at, show: false, frame: false, transparent: true, skipTaskbar: true, focusable: true, resizable: false });
    owner.setOpacity(0);
    owner.showInactive();
    dialog.showMessageBoxSync(owner, { type: 'error', title, message: title, detail: text, buttons: ['확인'], noLink: true });
  } catch {
    dialog.showErrorBox(title, text);
  } finally {
    if (owner && !owner.isDestroyed()) owner.destroy();
  }
}

module.exports = { center, areaOf, anchorOf, rectOrNull, gameAnchor, errorBox };
