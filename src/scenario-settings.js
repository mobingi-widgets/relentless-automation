'use strict';

const api = window.widget;
const picker = createSearchPicker(document.querySelector('#scenario-picker'), {
  onSelect: (id) => { current.selected = id; render(); },
});
const name = document.querySelector('#name');
const goals = document.querySelector('#goal-list');
const target = document.querySelector('#goals');
const templates = [...document.querySelectorAll('.template')];
const status = document.querySelector('#status');
const duplicate = document.querySelector('#duplicate');
const removeScenario = document.querySelector('#delete');
const stockType = 'application/x-relentless-stockpile';
const goalType = 'application/x-relentless-goal';
let current, items;
let draggedGoal, dropRow;

const selected = () => current.entries.find((entry) => entry.id === current.selected);
function renderOptions() {
  picker.setOptions(current.entries.map((entry) => [entry.id, entry.name || '새 시나리오']), current.selected);
}

function editGoal(index = null, type = 'stockpile') {
  const entry = selected();
  if (entry) api.scenario('open-goal', { index, goal: entry.goals[index], type });
}

// scenario-model.js label(): 비축 = a stock to reach, 횟수 수행 = what the run does (user 12-07)
function goalLabel(goal) {
  const n = goal.quantity.toLocaleString('ko-KR');
  const name = items[goal.item]?.label ?? goal.item;
  if (goal.type !== 'count') return `${name} ${n}개 비축`;
  return goal.method === 'gather' ? `${name} ${n}개 채집` : `${name} ${n}회 ${goal.method === 'craft' ? '제작' : '가공'}`;
}

function moveGoal(from, to) {
  if (from === to) return;
  const entries = selected().goals;
  entries.splice(to, 0, entries.splice(from, 1)[0]);
  const scrollTop = goals.scrollTop;
  renderGoals();
  goals.scrollTop = scrollTop;
}

function dropPosition(event) {
  const pointed = event.target.closest('.goal-row');
  const row = pointed ?? goals.lastElementChild;
  const bounds = row.getBoundingClientRect();
  const after = !pointed || event.clientY >= bounds.top + bounds.height / 2;
  return { row, after, index: Number(row.dataset.index) + Number(after) };
}

function clearDropRow() {
  if (dropRow) delete dropRow.dataset.dropSide;
  dropRow = null;
}

function renderGoals() {
  goals.replaceChildren();
  selected()?.goals.forEach((goal, index) => {
    const row = document.createElement('div');
    row.className = 'goal-row';
    row.dataset.index = String(index);
    const edit = document.createElement('button');
    edit.className = 'edit';
    edit.textContent = goalLabel(goal);
    edit.onclick = () => editGoal(index);
    const move = document.createElement('button');
    move.type = 'button';
    move.className = 'move';
    move.draggable = true;
    move.setAttribute('aria-label', `${edit.textContent} 순서 이동`);
    move.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
    move.ondragstart = (event) => {
      draggedGoal = index;
      row.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(goalType, String(index));
      event.dataTransfer.setDragImage(row, 12, row.offsetHeight / 2);
    };
    move.ondragend = () => { draggedGoal = null; row.classList.remove('dragging'); clearDropRow(); };
    move.onkeydown = (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const next = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (next < 0 || next >= selected().goals.length) return;
      moveGoal(index, next);
      goals.children[next].firstElementChild.focus();
    };
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    enabled.checked = goal.enabled !== false;
    enabled.setAttribute('aria-label', `${edit.textContent} 실행`);
    enabled.onchange = () => {
      if (enabled.checked) delete goal.enabled;
      else goal.enabled = false;
    };
    const remove = document.createElement('button');
    remove.className = 'remove';
    remove.textContent = '삭제';
    remove.setAttribute('aria-label', `${edit.textContent} 목표 삭제`);
    remove.onclick = () => { selected().goals.splice(index, 1); renderGoals(); };
    row.append(move, enabled, edit, remove);
    goals.append(row);
  });
}

function render() {
  draggedGoal = null;
  clearDropRow();
  renderOptions();
  const entry = selected();
  name.value = entry?.name ?? '';
  name.disabled = duplicate.disabled = removeScenario.disabled = !entry;
  for (const template of templates) template.disabled = !entry;
  renderGoals();
  status.textContent = '';
}

api.onFeed((message) => {
  if (message.type === 'scenario-init') { current = message.state; items = message.items; render(); }
  if (message.type === 'scenario-goal') {
    if (message.index === null) selected().goals.push(message.goal);
    else {
      const previous = selected().goals[message.index];
      selected().goals[message.index] = { ...message.goal, ...(previous.enabled === false && { enabled: false }) };
    }
    renderGoals();
    status.textContent = '';
  }
  if (message.type === 'scenario-error') status.textContent = message.message;
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!picker.cancelSearch()) api.scenario('cancel');
});
name.oninput = () => { selected().name = name.value; renderOptions(); };
document.querySelector('#new').onclick = () => {
  current.selected = crypto.randomUUID();
  current.entries.push({ id: current.selected, name: '', goals: [] });
  render();
  name.focus();
};
duplicate.onclick = () => {
  const entry = structuredClone(selected());
  const base = `${entry.name || '시나리오'} 복제`;
  entry.id = current.selected = crypto.randomUUID();
  entry.name = base;
  for (let suffix = 2; current.entries.some((other) => other.name === entry.name); suffix++) entry.name = `${base} ${suffix}`;
  current.entries.push(entry);
  render();
  name.select();
};
removeScenario.onclick = () => {
  const index = current.entries.findIndex((entry) => entry.id === current.selected);
  current.entries.splice(index, 1);
  current.selected = (current.entries[index] ?? current.entries[index - 1])?.id ?? null;
  render();
  status.textContent = '저장하면 목록에서 삭제됩니다.';
};
for (const template of templates) {
  template.ondragstart = (event) => {
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(stockType, template.id);
  };
  template.ondragend = () => target.classList.remove('drag-over');
  template.onclick = () => editGoal(null, template.id);
}
target.ondragover = (event) => {
  if (draggedGoal != null && event.dataTransfer.types.includes(goalType)) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    clearDropRow();
    const { row, after } = dropPosition(event);
    dropRow = row;
    row.dataset.dropSide = after ? 'after' : 'before';
    const { top, bottom } = goals.getBoundingClientRect();
    if (event.clientY >= top && event.clientY <= bottom) {
      if (event.clientY - top < 16) goals.scrollTop -= 16;
      else if (bottom - event.clientY < 16) goals.scrollTop += 16;
    }
    return;
  }
  if (!event.dataTransfer.types.includes(stockType)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  target.classList.add('drag-over');
};
target.ondragleave = (event) => {
  if (target.contains(event.relatedTarget)) return;
  target.classList.remove('drag-over');
  clearDropRow();
};
target.ondrop = (event) => {
  target.classList.remove('drag-over');
  if (draggedGoal != null && event.dataTransfer.getData(goalType) === String(draggedGoal)) {
    event.preventDefault();
    const { index } = dropPosition(event);
    const from = draggedGoal;
    draggedGoal = null;
    clearDropRow();
    goals.children[from].classList.remove('dragging');
    moveGoal(from, index > from ? index - 1 : index);
    return;
  }
  const type = event.dataTransfer.getData(stockType);
  if (!templates.some((template) => template.id === type)) return;
  event.preventDefault();
  editGoal(null, type);
};
document.querySelector('#cancel').onclick = () => api.scenario('cancel');
document.querySelector('#save').onclick = () => api.scenario('save', current);
