'use strict';

const box = document.getElementById('tip');
const { onFeed, ui } = window.widget;
let seq = 0;

function report() {
  if (!seq) return;
  const rect = box.getBoundingClientRect();
  ui('tip-size', { seq, w: Math.ceil(rect.width), h: Math.ceil(rect.height) });
}

onFeed((data) => {
  if (data.type !== 'tip') return;
  seq = data.seq;
  box.style.left = `${data.margin.l}px`;
  box.style.top = `${data.margin.t}px`;
  box.textContent = data.model.title;
  report();
});
new ResizeObserver(report).observe(box);
