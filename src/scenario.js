'use strict';

const name = document.querySelector('#name');
const progress = document.querySelector('#progress');

window.widget.onFeed((state) => {
  if (state.type === 'scenario-name') name.textContent = state.name;
  if (state.type === 'scenario-side') document.body.dataset.side = state.side;
  if (state.type === 'scenario-progress') {
    const percent = state.percent;
    progress.hidden = !Number.isFinite(percent) || percent < 0 || percent > 100;
    if (!progress.hidden) {
      progress.setAttribute('aria-valuenow', String(percent));
      progress.style.setProperty('--progress', String(percent / 100));
    } else {
      progress.removeAttribute('aria-valuenow');
      progress.style.removeProperty('--progress');
    }
  }
  if (state.type === 'active') {
    document.body.classList.toggle('active', state.on);
    document.body.classList.toggle('blocked', state.on && state.blocked);
    document.body.classList.toggle('stopping', state.on && Boolean(state.stopping));
  }
});
