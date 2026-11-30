'use strict';

const api = window.widget;
const budget = document.querySelector('#budget');
api.onFeed((message) => {
  if (message.type !== 'scenario-init') return;
  document.querySelector('#scenario-title').textContent = `${message.name} · 목표 ${message.enabled}/${message.total}개 실행`;
  document.querySelector('#optimized').hidden = !message.optimized;
  budget.max = String(message.budget.max);
  budget.step = String(message.budget.step);
  budget.value = String(message.budget.initial);
});
document.querySelector('#cancel').onclick = () => api.scenario('cancel');
document.querySelector('#goal-form').onsubmit = (event) => {
  event.preventDefault();
  api.scenario('run', budget.valueAsNumber);
};
