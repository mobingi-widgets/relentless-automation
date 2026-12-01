'use strict';

// 웹훅 등록 (user 2026-12-01): left = the hooks (checkbox = on/off without deleting, + 추가 picks a type), right = the
// chosen one's fields. Nothing is kept until 저장; 시험 보내기 sends with what is typed now. The address input is hidden
// by default (보기).
const api = window.widget;
const list = document.querySelector('#hook-list');
const add = document.querySelector('#add');
const addMenu = document.querySelector('#add-menu');
const form = document.querySelector('#form');
const empty = document.querySelector('#empty');
const type = document.querySelector('#type');
const name = document.querySelector('#name');
const url = document.querySelector('#url');
const reveal = document.querySelector('#reveal');
const test = document.querySelector('#test');
const testStatus = document.querySelector('#test-status');
const status = document.querySelector('#status');
let hooks = [];
let types = {};
let selected = null;
let max = 10;

const current = () => hooks.find((hook) => hook.id === selected);
const label = (hook) => hook.name || types[hook.type]?.label || '웹훅';

function renderList() {
  list.replaceChildren();
  for (const hook of hooks) {
    const row = document.createElement('div');
    row.className = 'hook-row';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', String(hook.id === selected));
    const on = document.createElement('input');
    on.type = 'checkbox';
    on.checked = hook.on;
    on.setAttribute('aria-label', `${label(hook)} 사용`);
    on.onchange = () => { hook.on = on.checked; };
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.textContent = label(hook);
    if (hook.name) {
      const kind = document.createElement('small');
      kind.textContent = types[hook.type]?.label ?? '';
      pick.append(kind);
    }
    pick.onclick = () => { selected = hook.id; render(); };
    row.append(on, pick);
    list.append(row);
  }
}

function render() {
  renderList();
  const hook = current();
  form.hidden = !hook;
  empty.hidden = !!hook;
  testStatus.textContent = '';
  testStatus.className = 'grow';
  if (!hook) return;
  type.textContent = types[hook.type]?.label ?? hook.type;
  name.value = hook.name;
  url.value = hook.url;
  showUrl(false);
}

function showUrl(on) {
  url.type = on ? 'text' : 'password';
  reveal.textContent = on ? '가리기' : '보기';
  reveal.setAttribute('aria-pressed', String(on));
}

function closeAddMenu() {
  addMenu.hidden = true;
  add.setAttribute('aria-expanded', 'false');
}

api.onFeed((message) => {
  if (message.type === 'webhook-init') {
    hooks = message.hooks;
    types = message.types;
    selected = hooks[0]?.id ?? null;
    addMenu.replaceChildren(...Object.entries(types).map(([id, t]) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.textContent = t.label;
      item.onclick = () => {
        closeAddMenu();
        const hook = { id: crypto.randomUUID(), type: id, name: '', url: '', on: true };
        hooks.push(hook);
        add.disabled = hooks.length >= max;
        selected = hook.id;
        status.textContent = '';
        render();
        url.focus();
      };
      return item;
    }));
    max = message.max;
    add.disabled = hooks.length >= max;
    render();
  }
  if (message.type === 'webhook-test' && message.id === selected) {
    testStatus.textContent = message.text;
    testStatus.className = `grow ${message.ok ? 'ok' : 'bad'}`;
    test.disabled = false;
  }
  if (message.type === 'webhook-error') status.textContent = message.message;
});

add.onclick = () => {
  const open = addMenu.hidden;
  addMenu.hidden = !open;
  add.setAttribute('aria-expanded', String(open));
  if (open) addMenu.querySelector('button')?.focus();
};
document.addEventListener('click', (event) => { if (!event.target.closest('#add-wrap')) closeAddMenu(); });
name.oninput = () => { current().name = name.value; status.textContent = ''; renderList(); };
url.oninput = () => { current().url = url.value.trim(); testStatus.textContent = ''; status.textContent = ''; };
reveal.onclick = () => showUrl(url.type === 'password');
test.onclick = () => {
  const hook = current();
  testStatus.className = 'grow';
  testStatus.textContent = '보내는 중…';
  test.disabled = true;
  api.webhook('test', { id: hook.id, type: hook.type, name: hook.name, url: hook.url });
};
document.querySelector('#remove').onclick = () => {
  const index = hooks.findIndex((hook) => hook.id === selected);
  hooks.splice(index, 1);
  selected = (hooks[index] ?? hooks[index - 1])?.id ?? null;
  status.textContent = '저장하면 목록에서 삭제됩니다.';
  add.disabled = false;
  render();
};
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!addMenu.hidden) { closeAddMenu(); add.focus(); return; }
  api.webhook('cancel');
});
document.querySelector('#cancel').onclick = () => api.webhook('cancel');
document.querySelector('#save').onclick = () => api.webhook('save', { hooks });
