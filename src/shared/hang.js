// hang.js - which side an overlay's content gathers to inside its window (common rule, user 2026-12-11): docked left ->
// left, docked right -> right, docked top / bottom or free -> the middle (dock.js hpos - an old setting with no dock:
// its align side). Sets <body data-hang="left|center|right"> on the page; the app's own CSS does the aligning (the
// content block, the head's pills, the 잠금 때 작게 line alike). Only the across side: up and down stay with the dock's
// edge / valign as before.
//   const hang = require('./shared/hang').create({ win, cfg: () => cfg });
//   hang.sync()   after every place() (a dock change ends in one) - sends only a change
//   hang.reset()  after the page (re)loads - the next sync sends again
'use strict';

const { hpos } = require('./dock');

function create({ win, cfg }) {
  let sent = null;
  return {
    side: () => hpos(cfg() || {}),
    sync() {
      if (!win || win.isDestroyed()) return;
      const side = hpos(cfg() || {});
      if (side === sent) return;
      sent = side;
      win.webContents.executeJavaScript(`document.body && (document.body.dataset.hang = ${JSON.stringify(side)})`)
        .catch(() => { sent = null; });
    },
    reset() { sent = null; },
  };
}

module.exports = { create, hpos };
