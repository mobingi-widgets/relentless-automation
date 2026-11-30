'use strict';

const api = window.widget;
const item = document.querySelector('#item');
const qty = document.querySelector('#quantity');
const options = document.querySelector('#options');
const status = document.querySelector('#status');
const note = document.querySelector('#material-note');
let items, selectedItem;
const picker = createSearchPicker(document.querySelector('#item-picker'), {
  invalidMessage: '검색 결과에서 아이템 유형을 선택하세요.',
  onSelect: (id) => { selectedItem = id; renderOptions(); },
});

function refreshDependencies() {
  const fields = [...options.querySelectorAll('input[type=checkbox]')];
  for (const field of fields) {
    if (field.dataset.unavailable || !field.dataset.parent) continue;
    field.disabled = !fields.find((option) => option.value === field.dataset.parent)?.checked;
    if (field.disabled) field.checked = false;
  }
  for (const group of options.querySelectorAll('[data-material]')) {
    group.hidden = !fields.find((field) => field.value === group.dataset.material && !field.disabled)?.checked;
  }
}

function renderOptions(checked = [], gatherModes = {}) {
  const selected = items[selectedItem];
  note.textContent = selected.note ?? (selected.craft ? '목표 수량에 필요한 재료를 모두 모은 뒤 제작합니다.'
    : '보유 재료를 먼저 쓰고, 선택한 부족분만 채집·가공합니다.');
  if (selected.stockOnly) note.textContent += ` ${selected.stockOnly}는 보유 재고를 사용합니다.`;
  const depths = new Map();
  options.replaceChildren(...selected.options.flatMap(({ id, label, parent, material, modes, disabled = false }) => {
    const row = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = id;
    checkbox.disabled = disabled;
    if (disabled) checkbox.dataset.unavailable = 'true';
    checkbox.checked = !disabled && checked.includes(id);
    const depth = parent ? depths.get(parent) + 1 : 0;
    depths.set(id, depth);
    if (parent) { row.dataset.depth = depth; checkbox.dataset.parent = parent; }
    row.append(checkbox, label);
    if (!modes) return [row];
    const group = document.createElement('div');
    group.dataset.material = id;
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', `${material} 채집 방식`);
    const labels = { direct: `${material} 직접 채집`, optimal: '최적 채집', fast: '최적 고속 채집' };
    group.append(...modes.map((mode) => {
      const choice = document.createElement('label');
      choice.dataset.depth = depth + 1;
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = id;
      radio.value = mode;
      radio.checked = mode === (gatherModes[id] ?? 'direct');
      choice.append(radio, labels[mode]);
      return choice;
    }));
    return [row, group];
  }));
  refreshDependencies();
}

api.onFeed((message) => {
  if (message.type === 'scenario-init') {
    items = message.items;
    selectedItem = message.goal?.item ?? Object.keys(items)[0];
    picker.setOptions(Object.entries(items).map(([id, { label }]) => [id, label]), selectedItem);
    if (message.goal) qty.value = message.goal.quantity;
    renderOptions(message.goal?.options, message.goal?.gatherModes);
  }
  if (message.type === 'scenario-error') status.textContent = message.message;
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!picker.cancelSearch()) api.scenario('cancel');
});
options.onchange = refreshDependencies;
document.querySelector('#cancel').onclick = () => api.scenario('cancel');
document.querySelector('#goal-form').onsubmit = (event) => {
  event.preventDefault();
  if (!selectedItem || !item.reportValidity()) return;
  api.scenario('save-goal', { goal: { type: 'stockpile', item: selectedItem, quantity: qty.valueAsNumber,
    options: [...options.querySelectorAll('input[type=checkbox]:checked:not(:disabled)')].map((field) => field.value),
    gatherModes: Object.fromEntries([...options.querySelectorAll('[data-material]:not([hidden]) input:checked')]
      .map((field) => [field.name, field.value])) } });
};
