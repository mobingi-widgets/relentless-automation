// The 앱 로그 card (applog-ui.js): the entries as lines - a click opens its full text (and when it repeated); a 🪶
// toast's entry comes opened and in view. 복사 (made in the main process) says 복사됨 a moment; 닫기 or Esc closes.
// The window is sized to the card's whole height (cardsize.js) up to the screen, as the other cards.
const $ = (id) => document.getElementById(id);
const open = new Set();                // the entries opened (kept over a refresh)
let flash = null;
let levels = { info: '정보', warn: '경고', error: '오류' };

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function draw(entries, focus) {
  const list = $('list');
  const keep = list.scrollTop;
  list.replaceChildren();
  if (!entries.length) { list.appendChild(el('div', 'empty', '기록 없음')); return; }
  let focused = null;
  for (const e of entries) {
    const row = el('div', `e${open.has(e.id) ? ' open' : ''}${e.id === focus ? ' focus' : ''}`);
    row.dataset.id = e.id;
    const line = el('div', 'line');
    line.append(el('span', 'when', String(e.t || '').slice(5, 16)), el('span', `lv ${e.level}`, levels[e.level] || e.level),
      el('span', 'src', e.src || ''), el('span', 'msg', e.msg || ''));
    if (e.n > 1) line.appendChild(el('span', 'rep', `×${e.n}`));
    if (e.dev) line.appendChild(el('span', 'dev', '개발 사본'));
    const more = [];
    if (e.n > 1) more.push(`${e.n}번 · 처음 ${e.t} · 마지막 ${e.last}`);
    if (e.detail) more.push(e.detail);
    if (!more.length) more.push(e.msg || '');
    row.append(line, el('div', 'more', more.join('\n')));
    line.addEventListener('click', () => {
      row.classList.toggle('open');
      if (row.classList.contains('open')) open.add(e.id); else open.delete(e.id);
    });
    list.appendChild(row);
    if (e.id === focus) focused = row;
  }
  if (focused) focused.scrollIntoView({ block: 'nearest' });
  else list.scrollTop = keep;
}

window.applog.onModel((m) => {
  if (m.levels) levels = m.levels;
  if (m.focus) open.add(m.focus);
  if (m.entries) draw(m.entries, m.focus);
  if (m.copied) {
    const b = $('copy');
    b.textContent = '복사됨';
    b.classList.add('done');
    clearTimeout(flash);
    flash = setTimeout(() => { b.textContent = '복사'; b.classList.remove('done'); }, 1500);
  }
});
$('copy').addEventListener('click', () => window.applog.act('copy'));
$('folder').addEventListener('click', () => window.applog.act('folder'));
$('close').addEventListener('click', () => window.applog.act('close'));
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.applog.act('close'); });
let told = 0;
function report() {
  const h = Math.ceil(window.cardHeight($('card')));
  if (h === told) return;
  told = h;
  window.applog.act('height', h);
}
new ResizeObserver(report).observe($('card'));
new ResizeObserver(report).observe($('list'));
window.addEventListener('resize', report);
if (document.fonts) {
  document.fonts.ready.then(report);
  document.fonts.addEventListener('loadingdone', report);
}
report();
// a button held on the card: the window keeps the mouse until it is let go (cardwin.js)
$('card').addEventListener('pointerdown', () => window.applog.act('hold', true));
for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, () => window.applog.act('hold', false));
window.addEventListener('blur', () => window.applog.act('hold', false));
