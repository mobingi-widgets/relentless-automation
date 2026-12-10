'use strict';

// the goal window: 아이템 비축 (stockpile) or 횟수 수행 (count, user 12-07). The item comes from the 아이템 선택 modal
// (item-picker.html, opened by the main process over this window); the legacy items keep their own options
// (gather modes, notes), any other catalog item gets its recipe tree from goal-tree.js.
const api = window.widget;
const $ = (s) => document.querySelector(s);
const itemButton = $('#item');
const itemName = $('#item-name');
const method = $('#method');
const recipe = $('#recipe');
const qty = $('#quantity');
const qtyLabel = $('#quantity-label');
const options = $('#options');
const status = $('#status');
const note = $('#material-note');
const estimate = $('#estimate');
const METHOD_WORD = { craft: '제작', alter: '가공', gather: '채집' };
const METHOD_KEY = { c: 'craft', a: 'alter', g: 'gather' };
const TITLES = { stockpile: '목표 설정 · 아이템 비축', count: '목표 설정 · 횟수 수행', mass: '목표 설정 · 아이템 양산' };
let items, catalog, ix, type = 'stockpile';
let before = [];    // 아이템 양산: the goals that run first (their materials are left out of the estimate - user 12-10)
let asked = 0;      // the estimate asked last (an older answer is dropped)
let current = null; // { legacy: id } | { name, method, recipe }
let generic = [];   // goalTree.options of the current generic item

const legacyByName = () => new Map(Object.entries(items).map(([id, { label }]) => [label, id]));
const catalogRow = (name) => catalog?.items.find((row) => row[0] === name);
const methodsOf = (name) => [...(catalogRow(name)?.[1] ?? '')].map((m) => METHOD_KEY[m]).filter(Boolean);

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

function checkboxRows(list, checked, depths, gatherModes = {}) {
  return list.flatMap(({ id, label, parent, material, modes, disabled = false }) => {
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
  });
}

function showSelect(select, label, choices, value) {
  const show = choices.length > 1;
  select.hidden = label.hidden = !show;
  select.replaceChildren(...choices.map(([v, text]) => new Option(text, v, false, String(v) === String(value))));
}

function render(checked = [], gatherModes = {}) {
  const materials = $('#materials');
  if (current?.legacy) {
    const selected = items[current.legacy];
    itemName.textContent = selected.label;
    showSelect(method, $('#method-label'), [], null);
    showSelect(recipe, $('#recipe-label'), [], null);
    note.textContent = selected.note ?? (selected.craft ? '목표 수량에 필요한 재료를 모두 모은 뒤 제작합니다.'
      : '보유 재료를 먼저 쓰고, 선택한 부족분만 채집·가공합니다.');
    if (selected.stockOnly) note.textContent += ` ${selected.stockOnly}는 보유 재고를 사용합니다.`;
    qtyLabel.textContent = '목표 수량';
    materials.hidden = false;
    options.replaceChildren(...checkboxRows(selected.options, checked, new Map(), gatherModes));
    refreshDependencies();
    return;
  }
  if (!current) {
    itemName.textContent = '아이템 고르기';
    itemButton.classList.add('empty');
    materials.hidden = true;
    note.textContent = '';
    return;
  }
  itemButton.classList.remove('empty');
  itemName.textContent = current.name;
  const ways = methodsOf(current.name).filter((m) => type === 'count' || m !== 'gather' || (type === 'stockpile' && methodsOf(current.name).length === 1));
  showSelect(method, $('#method-label'), ways.map((m) => [m, METHOD_WORD[m]]), current.method);
  const recipes = window.goalTree.recipesOf(ix, current.name, current.method);
  showSelect(recipe, $('#recipe-label'), recipes.map((r, i) => [i, `${i + 1} · ${Object.entries(r.inputs).map(([m, n]) => `${m} ${n}`).join(', ')}`]), current.recipe ?? 0);
  qtyLabel.textContent = type === 'count' ? `${METHOD_WORD[current.method]} ${current.method === 'gather' ? '개수' : '횟수'}` : '목표 수량';
  generic = current.method === 'gather' ? [] : window.goalTree.options(ix, current.name, current.method, current.recipe ?? 0);
  // 아이템 양산: no gathering - the sub crafts / works only (user 12-10)
  if (type === 'mass') generic = generic.filter(({ id, disabled }) => !disabled && !id.startsWith('g:'));
  materials.hidden = !generic.length;
  options.replaceChildren(...checkboxRows(generic, checked, new Map()));
  note.textContent = type === 'mass' ? '가진 재료로 만들 수 있는 만큼 만들면 끝납니다. 실행할 때 재고를 다시 셉니다.'
    : type === 'count'
    ? { craft: '정한 횟수만큼 제작하면 끝납니다.', alter: '정한 횟수만큼 가공을 맡기면 끝납니다.', gather: '정한 개수만큼 채집하면 끝납니다.' }[current.method]
      + (generic.length ? ' 보유 재료를 먼저 쓰고, 선택한 부족분만 채집·가공합니다.' : '')
    : current.method === 'gather' ? '부족한 만큼 채집합니다.' : '보유 재료를 먼저 쓰고, 선택한 부족분만 채집·가공합니다.';
  refreshDependencies();
  askEstimate();
}

function chosenGoal() {
  const ids = [...options.querySelectorAll('input[type=checkbox]:checked:not(:disabled)')].map((field) => field.value);
  const goal = { type, item: current.name, method: current.method, options: window.goalTree.chosen(generic, ids) };
  if (type !== 'mass') goal.quantity = qty.valueAsNumber;
  if (window.goalTree.recipesOf(ix, current.name, current.method).length > 1) goal.recipe = current.recipe ?? 0;
  return goal;
}

// the 예상 줄 (user 12-10): the main process reads the stock (free) and plans the most counts it makes
function askEstimate() {
  estimate.hidden = type !== 'mass' || !current || !!current.legacy;
  if (estimate.hidden) return;
  asked += 1;
  estimate.classList.remove('zero');
  estimate.replaceChildren(Object.assign(document.createElement('b'), { textContent: '예상을 세는 중…' }));
  api.scenario('estimate', { key: asked, goal: chosenGoal(), before });
}

function showEstimate({ key, result, error }) {
  if (key !== asked || estimate.hidden) return;
  const b = (text) => Object.assign(document.createElement('b'), { textContent: text });
  const why = (text) => Object.assign(document.createElement('span'), { className: 'why', textContent: text });
  if (error) { estimate.replaceChildren(b(error)); return; }
  const n = (value) => value.toLocaleString('ko-KR');
  const ahead = result.before ? ' · 앞 목표 재료는 빼고 계산' : '';
  estimate.classList.toggle('zero', !result.count);
  if (!result.count) {
    estimate.replaceChildren(b('지금 재고로는 만들 수 없습니다'),
      ...(result.short ? [why(`먼저 떨어지는 재료: ${result.short}${result.before ? ' · 앞 목표가 만들면 실행 때 다시 셉니다' : ''}`)] : []));
    return;
  }
  const hours = result.hours > 0 ? ` · 가공 대기 약 ${n(Math.max(1, Math.round(result.hours)))}시간` : '';
  estimate.replaceChildren(b(`예상 약 ${n(result.count)}회 · 날개 약 ${n(result.wings)}개`), `${hours}${ahead}`,
    ...(result.short ? [why(`먼저 떨어지는 재료: ${result.short}`)] : []));
}

function choose(name, saved = null) {
  const legacy = type === 'stockpile' ? legacyByName().get(name) ?? (items[name] ? name : null) : null;
  if (legacy) { current = { legacy }; render(saved?.options, saved?.gatherModes); return; }
  const ways = methodsOf(name).filter((m) => type !== 'mass' || m !== 'gather');
  if (!ways.length) { status.textContent = '이 아이템은 고를 수 없습니다.'; return; }
  const want = saved?.method && ways.includes(saved.method) ? saved.method : ways[0];
  current = { name, method: want, recipe: saved?.recipe ?? 0 };
  status.textContent = '';
  render(saved?.options);
}

api.onFeed((message) => {
  if (message.type === 'scenario-init') {
    items = message.items;
    catalog = message.catalog;
    ix = catalog && window.goalTree.index(catalog);
    type = Object.hasOwn(TITLES, message.goalType) ? message.goalType : 'stockpile';
    before = Array.isArray(message.before) ? message.before : [];
    document.body.dataset.type = type;
    $('#title').textContent = TITLES[type];
    $('#basis').hidden = type !== 'stockpile';
    // 아이템 양산: no quantity (user 12-10)
    qty.hidden = qtyLabel.hidden = type === 'mass';
    qty.required = type !== 'mass';
    if (message.goal?.quantity) qty.value = message.goal.quantity;
    const g = message.goal;
    if (g) choose(g.item in (items ?? {}) && type === 'stockpile' ? items[g.item].label : g.item, g);
    else if (type === 'stockpile') choose(items[Object.keys(items)[0]].label);
    else { current = null; render(); }
  }
  if (message.type === 'scenario-picked') { choose(message.name); if (!qty.hidden) qty.focus(); }
  if (message.type === 'scenario-estimate') showEstimate(message);
  if (message.type === 'scenario-error') status.textContent = message.message;
});
const openPicker = () => api.scenario('open-picker', { mode: type, selected: current?.legacy ? items[current.legacy].label : current?.name ?? null });
itemButton.onclick = openPicker;
method.onchange = () => { current.method = method.value; current.recipe = 0; render(); };
recipe.onchange = () => { current.recipe = Number(recipe.value); render(); };
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  api.scenario('cancel');
});
options.onchange = () => { refreshDependencies(); askEstimate(); };
$('#cancel').onclick = () => api.scenario('cancel');
$('#goal-form').onsubmit = (event) => {
  event.preventDefault();
  if (!current) { status.textContent = '아이템을 골라 주세요.'; itemButton.focus(); return; }
  const ids = [...options.querySelectorAll('input[type=checkbox]:checked:not(:disabled)')].map((field) => field.value);
  if (current.legacy) {
    api.scenario('save-goal', { goal: { type: 'stockpile', item: current.legacy, quantity: qty.valueAsNumber, options: ids,
      gatherModes: Object.fromEntries([...options.querySelectorAll('[data-material]:not([hidden]) input:checked')]
        .map((field) => [field.name, field.value])) } });
    return;
  }
  api.scenario('save-goal', { goal: chosenGoal() });
};
