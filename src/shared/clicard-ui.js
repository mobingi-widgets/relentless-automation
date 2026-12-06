// The 커넥터 위치 card's page (clicard.js has the rules; this draws what it sends and passes the presses on).
// The box is checked as it is typed or pasted (a moment after the last key); Enter = 저장, Esc = 닫기.
const $ = (id) => document.getElementById(id);
const KIND = { searching: '찾는 중…', auto: '자동', picked: '지정', none: '찾지 못함' };
let last = null;
window.cli.onModel((m) => {
  last = m;
  const s = m.state || { kind: 'searching' };
  $('state').className = `state ${s.kind}`;
  $('state').querySelector('.k').textContent = KIND[s.kind] || '';
  $('state').querySelector('.v').textContent = s.kind === 'none' ? (s.kept ? `· 지정 ${s.kept} 유지` : '') : (s.path || '');
  if (m.fill != null) $('in').value = m.fill;
  $('msg').textContent = m.msg || '';
  $('in').classList.toggle('bad', !!m.msg);
  $('save').disabled = !m.canSave;
  $('auto').disabled = !!m.busy;
  $('find').disabled = !!m.busy;
});
let timer = null;
$('in').addEventListener('input', () => {
  clearTimeout(timer);
  timer = setTimeout(() => window.cli.act('input', $('in').value), 150);
});
$('in').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { clearTimeout(timer); window.cli.act('input', $('in').value); setTimeout(() => window.cli.act('save'), 0); }
});
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.cli.act('close'); });
$('find').addEventListener('click', () => window.cli.act('find'));
$('auto').addEventListener('click', () => window.cli.act('auto'));
$('close').addEventListener('click', () => window.cli.act('close'));
$('save').addEventListener('click', () => window.cli.act('save'));

// the window as tall as the card (cardsize.js), told whenever it changes
let told = 0;
function report() {
  const h = Math.ceil(window.cardHeight($('card')));
  if (h === told) return;
  told = h;
  window.cli.act('height', h);
}
new ResizeObserver(report).observe($('card'));
window.addEventListener('resize', report);
if (document.fonts) {
  document.fonts.ready.then(report);
  document.fonts.addEventListener('loadingdone', report);
}
report();
// a button held on the card: the window keeps the mouse until it is let go (cardwin.js)
$('card').addEventListener('pointerdown', () => window.cli.act('hold', true));
for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, () => window.cli.act('hold', false));
window.addEventListener('blur', () => window.cli.act('hold', false));
