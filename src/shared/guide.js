// Draws dock.js's model: { w, h, zones: [{name, x, y, w, h, hit, other}], lines: [{v, at, on}],
// box: {x, y, w, h, anchor}, ruler: {x1, y1, x2, y2, text} | null (the margin), mid: {v, at, hot} | null (the
// middle line), label: {text, bad} } - all in DIP relative to the game window.
const layer = document.getElementById('layer');
const box = document.getElementById('box');
const label = document.getElementById('label');

function el(cls) {
  const e = document.createElement('div');
  e.className = cls;
  return e;
}
const px = (n) => `${Math.round(n)}px`;

window.guide.onModel((m) => {
  layer.replaceChildren();
  for (const l of m.lines) {
    const e = el(`line ${l.v ? 'v' : 'h'}${l.on ? ' on' : ''}`);
    if (l.v) e.style.left = px(l.at); else e.style.top = px(l.at);
    layer.appendChild(e);
  }
  // the middle line it flips to the opposite edge at (lit when close), and the margin from the docked edge
  if (m.mid) {
    const e = el(`mid ${m.mid.v ? 'v' : 'h'}${m.mid.hot ? ' hot' : ''}`);
    if (m.mid.v) e.style.left = px(m.mid.at); else e.style.top = px(m.mid.at);
    layer.appendChild(e);
  }
  if (m.ruler) {
    const r = m.ruler;
    const v = r.x1 === r.x2;
    const e = el(`ruler ${v ? 'v' : 'h'}`);
    Object.assign(e.style, v ? { left: px(r.x1), top: px(Math.min(r.y1, r.y2)), height: px(Math.abs(r.y2 - r.y1)) }
      : { top: px(r.y1), left: px(Math.min(r.x1, r.x2)), width: px(Math.abs(r.x2 - r.x1)) });
    layer.appendChild(e);
    if (Math.abs(v ? r.y2 - r.y1 : r.x2 - r.x1) >= 12) {        // its number beside it, when there is a ruler to see
      const t = el('rtext');
      t.textContent = r.text;
      Object.assign(t.style, v ? { left: px(r.x1 + 6), top: px((r.y1 + r.y2) / 2 - 8) } : { left: px((r.x1 + r.x2) / 2 - 20), top: px(r.y1 + 4) });
      layer.appendChild(t);
    }
  }
  for (const z of m.zones) {
    const e = el(`zone${z.hit ? ' hit' : ''}${z.other ? ' other' : ''}`);
    Object.assign(e.style, { left: px(z.x), top: px(z.y), width: px(z.w), height: px(z.h) });
    const s = document.createElement('span');
    s.textContent = z.name;
    e.appendChild(s);
    layer.appendChild(e);
  }
  Object.assign(box.style, { left: px(m.box.x), top: px(m.box.y), width: px(m.box.w), height: px(m.box.h) });
  box.className = [m.label.bad ? 'bad' : '', m.box.anchor || ''].filter(Boolean).join(' ');
  label.textContent = m.label.text;
  label.className = m.label.bad ? 'bad' : '';
  // under the overlay if there is room, else above it; kept inside the game window
  const lw = label.offsetWidth;
  const lh = label.offsetHeight;
  let ly = m.box.y + m.box.h + 6;
  if (ly + lh > m.h) ly = Math.max(0, m.box.y - lh - 6);
  const lx = Math.max(4, Math.min(m.box.x, m.w - lw - 4));
  Object.assign(label.style, { left: px(lx), top: px(ly) });
});
