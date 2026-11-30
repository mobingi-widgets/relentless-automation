'use strict';

const button = document.querySelector('#switch');
const lockHelp = document.querySelector('#lock-help');
const { ui, onFeed } = window.widget;
let press = null;
let dragged = false;

button.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  dragged = false;
  press = { id: event.pointerId, x: event.clientX, y: event.clientY };
  button.setPointerCapture(event.pointerId);
});
button.addEventListener('pointermove', (event) => {
  if (!press || event.pointerId !== press.id || dragged) return;
  if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 5) return;
  dragged = true;
  ui('drag');
});
button.addEventListener('pointerup', (event) => {
  if (!press || event.pointerId !== press.id) return;
  press = null;
  if (dragged) ui('drop');
});
button.addEventListener('lostpointercapture', () => { press = null; });
button.addEventListener('click', (event) => {
  if (!dragged || event.detail === 0) ui('activate');
});
button.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  ui('menu');
});
window.watchHitRects('#switch', (rects) => ui('hits', rects));
onFeed((state) => {
  if (state.type === 'lock') {
    ui('lock-tip', lockHelp.hidden ? null : lockHelp.textContent);
    return;
  }
  if (state.type !== 'active') return;
  document.body.classList.toggle('active', state.on);
  document.body.classList.toggle('blocked', state.on && state.blocked);
  document.body.classList.toggle('stopping', state.on && Boolean(state.stopping));
  button.setAttribute('aria-label', state.stopping === 'finish' ? '종료 예정 · 강제 중단' : state.stopping === 'force'
    ? '중단 요청 중' : state.on ? '현재 작업 후 중지' : '극악무도한 자동화');
  button.setAttribute('aria-pressed', String(state.on));
});
