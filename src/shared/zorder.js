// zorder.js - the windows' stacking order, put right only where it is wrong (user 2026-12-01: "자꾸 위젯과 창들이
// 주기적으로 깜박거리는데 ... 매 번 depth 를 새로 빠드득 갈지 말고, 위계 상태를 점검해서 diff 만 위계를 조절할 수는 없나요?").
//
// Before: every 2 s each program set always-on-top again and moved every window of its to the top, one after the
// other - redrawn each time, for a moment in another order: the flicker. Now:
//   arrange(raise)  runs the program's own raise (its order, its rules: overlay < tooltip / toast < dialogs ...) in a
//                   record mode - the moveTop / setAlwaysOnTop calls are noted, not done; the order they would give
//                   (each window where its last moveTop puts it, bottom first) is the order wanted
//   then            the tracker (gamewin.ps1 / the widget's feed.py: "zorder") tells the real order - these windows
//                   and the game's, top first - and which are always-on-top
//   then            the least that makes it right: the windows from the first one out of place on (bottom first)
//                   are moved up, in order - none when it is right already; always-on-top set again only on a window
//                   that lost it
// No tracker (not started, gone, no answer within ASK_MS): the raise is run as it is (the old way) - never worse.
// One question at a time: a raise asked for meanwhile is run once on the answer.
//
// create({ ask(id, hwnds) -> bool (sent; false: no tracker), wrap?(fn) - around every real move (mobingi-addon: its
//   runtime's quietly - an add-on window moved must not start another restack) })
//   .arrange(raise)   .reply(obj)  (the tracker's {"type":"zorder", id, order: [hwnd | "game"] top first, topmost: [hwnd]})
//   .stats()          { asked, answered, fallback, moved, pinned, skipped }
// plan(want, order, topmost) -> { move: [i], pin: [i] } - pure (unit tests): want = [hwnd] bottom first (the game,
// if any, first as "game"); order = the tracker's, top first.
'use strict';

const ASK_MS = 1000;

const hwndOf = (w) => {
  try {
    const b = w.getNativeWindowHandle();
    return b.length >= 8 ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0));
  } catch { return null; }
};

function plan(want, order, topmost) {
  const pos = new Map();
  const bottomFirst = [...order].reverse();
  bottomFirst.forEach((h, i) => pos.set(String(h), i));
  const top = new Set((topmost || []).map(String));
  let last = -1;
  let k = 0;
  for (; k < want.length; k += 1) {
    const h = String(want[k]);
    const p = pos.has(h) ? pos.get(h) : -1;
    if (p <= last || (h !== 'game' && !top.has(h))) break;
    last = p;
  }
  const move = [];
  const pin = [];
  for (let i = k; i < want.length; i += 1) {
    if (want[i] === 'game') continue;          // (never moved: the game is only what ours must be above)
    move.push(i);
    if (!top.has(String(want[i]))) pin.push(i);
  }
  return { move, pin };
}

// raise() run with moveTop / setAlwaysOnTop noted instead of done -> [{ w, level }] bottom first (each window once,
// where its last moveTop puts it). Every window of the process gets the two for the run, on the window itself (a
// window's own methods - a subclass's, a test harness's - would hide a prototype's), then what it had is put back.
function record(raise) {
  const { BrowserWindow } = require('electron');
  const seq = [];
  const level = new Map();
  const saved = [];
  for (const w of BrowserWindow.getAllWindows()) {
    const own = {};
    for (const m of ['moveTop', 'setAlwaysOnTop']) own[m] = Object.prototype.hasOwnProperty.call(w, m) ? { v: w[m] } : null;
    const realAot = w.setAlwaysOnTop;
    saved.push([w, own]);
    w.moveTop = () => { seq.push(w); };
    w.setAlwaysOnTop = (flag, lv, rel) => { if (flag) level.set(w, [lv, rel]); else realAot.call(w, flag, lv, rel); };
  }
  try { raise(); } finally {
    for (const [w, own] of saved) {
      for (const m of ['moveTop', 'setAlwaysOnTop']) { if (own[m]) w[m] = own[m].v; else delete w[m]; }
    }
  }
  const out = [];
  const seen = new Set();
  for (let i = seq.length - 1; i >= 0; i -= 1) {
    const w = seq[i];
    if (seen.has(w)) continue;
    seen.add(w);
    out.unshift({ w, level: level.get(w) || ['screen-saver'] });
  }
  return out.filter((x) => !x.w.isDestroyed() && x.w.isVisible());     // (BrowserWindow.getAllWindows: all of them)
}

function create({ ask, wrap = (fn) => fn() }) {
  let id = 0;
  let pending = null;              // { id, want: [{ w, h, level }], timer }
  let again = null;                // a raise asked for while one was waiting
  const st = { asked: 0, answered: 0, fallback: 0, moved: 0, pinned: 0, skipped: 0 };

  function arrange(raise) {
    if (pending) { again = raise; return; }
    const want = record(raise).map((x) => ({ ...x, h: hwndOf(x.w) })).filter((x) => x.h);
    if (!want.length) return;
    id += 1;
    const sent = ask(id, want.map((x) => x.h));
    if (!sent) { st.fallback += 1; wrap(raise); return; }
    st.asked += 1;
    const mine = { id, want, raise, timer: null };
    mine.timer = setTimeout(() => {
      if (pending !== mine) return;
      pending = null;
      st.fallback += 1;
      wrap(raise);
      next();
    }, ASK_MS);
    pending = mine;
  }

  function next() {
    if (!again) return;
    const r = again;
    again = null;
    arrange(r);
  }

  function reply(obj) {
    if (!obj || obj.type !== 'zorder' || !pending || obj.id !== pending.id) return;
    const p = pending;
    pending = null;
    clearTimeout(p.timer);
    st.answered += 1;
    const order = Array.isArray(obj.order) ? obj.order.map(String) : [];
    const hasGame = order.includes('game');
    const want = p.want.filter((x) => !x.w.isDestroyed() && x.w.isVisible());
    const hs = [...(hasGame ? ['game'] : []), ...want.map((x) => x.h)];
    const r = plan(hs, order, obj.topmost);
    const off = hasGame ? 1 : 0;
    const pin = new Set(r.pin);
    if (!r.move.length) st.skipped += 1;
    else {
      wrap(() => {
        for (const i of r.move) {
          const x = want[i - off];
          try {
            if (x.w.isDestroyed()) continue;
            if (pin.has(i)) { x.w.setAlwaysOnTop(true, ...x.level); st.pinned += 1; }
            x.w.moveTop();
            st.moved += 1;
          } catch { /* gone */ }
        }
      });
    }
    next();
  }

  return { arrange, reply, stats: () => ({ ...st }), busy: () => !!pending };
}

module.exports = { create, plan, record, hwndOf, ASK_MS };
