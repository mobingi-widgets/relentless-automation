'use strict';

// 아이템 선택 (user 12-07: the modal, picture 5): search by name, the types on the left (the game's crafting menu + 채집),
// grade chips for what the type holds. In a 비축 goal equipment is dimmed with ⓘ - the stock read cannot count it - and
// the line under the list says what to use instead (approved wording).
// Each row starts with its icon (item-icons.js: fan-redrawn SVG, user 12-07); the long name ellipsizes, the tags stay on one line.
// payload: { items: [[name, methods, type, grade, equip]], mode: 'stockpile' | 'count', selected: name | null }
const api = window.widget;
const search = document.querySelector('#search');
const rail = document.querySelector('#rail');
const grades = document.querySelector('#grades');
const list = document.querySelector('#list');
const empty = document.querySelector('#empty');
const hint = document.querySelector('#hint');
const choose = document.querySelector('#choose');

const TYPES = ['전체', '가공', '무기', '방어구', '장신구', '도구', '아이템', '음식', '데코', '채집'];
const METHOD = { c: '제작', a: '가공', g: '채집' };
const key = (text) => text.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('ko-KR');
let items = [];
let order = [];
let mode = 'stockpile';
let type = '전체';
let grade = null;
let selected = null;
let active = -1;
let shown = [];
const icons = new Map();

function icon(row) {
  if (!icons.has(row[0])) {
    const box = document.createElement('span');
    box.className = 'ico';
    box.innerHTML = window.itemIcons?.svg(row[0], row[2], 20) ?? '';
    icons.set(row[0], box);
  }
  return icons.get(row[0]).cloneNode(true);
}

const inType = (row, t) => t === '전체' || (t === '가공' ? row[1].includes('a') : t === '채집' ? row[1].includes('g') : row[1].includes('c') && row[2] === t);
const off = (row) => mode === 'stockpile' && row[4] === 1;

function stockHint() {
  const b = (text) => Object.assign(document.createElement('b'), { textContent: text });
  hint.replaceChildren('ⓘ ', b('장비'), '는 개수를 셀 수 없어 비축 목표로 고를 수 없습니다 · ', b('횟수 수행'), ' 목표를 사용해 주세요');
}

function renderRail() {
  rail.replaceChildren(...TYPES.map((t) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(t === type));
    const query = key(search.value);
    const count = items.filter((row) => inType(row, t) && (!query || key(row[0]).includes(query))).length;
    button.append(t, Object.assign(document.createElement('span'), { textContent: count.toLocaleString('ko-KR') }));
    button.onclick = () => { type = t; grade = null; render(); };
    return button;
  }));
}

function renderGrades() {
  const present = new Set(items.filter((row) => inType(row, type)).map((row) => row[3]).filter(Boolean));
  const chips = order.filter((g) => present.has(g));
  if (grade && !present.has(grade)) grade = null;
  grades.replaceChildren(...(chips.length > 1 ? ['전체', ...chips] : []).map((g) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = g;
    button.setAttribute('aria-pressed', String(g === '전체' ? grade === null : g === grade));
    button.onclick = () => { grade = g === '전체' ? null : g; render(); };
    return button;
  }));
}

function highlight(index, scroll = true) {
  list.children[active]?.removeAttribute('data-active');
  active = index;
  const row = list.children[index];
  const item = shown[index];
  hint.hidden = !(item && off(item));
  choose.disabled = !item || off(item);
  if (!row) return;
  row.dataset.active = '';
  if (scroll) row.scrollIntoView({ block: 'nearest' });
}

function render() {
  renderRail();
  renderGrades();
  const query = key(search.value);
  shown = items.filter((row) => inType(row, type) && (!grade || row[3] === grade) && (!query || key(row[0]).includes(query)));
  list.replaceChildren(...shown.map((row, index) => {
    const el = document.createElement('div');
    el.className = off(row) ? 'opt off' : 'opt';
    el.setAttribute('role', 'option');
    el.setAttribute('aria-selected', String(row[0] === selected));
    el.append(icon(row), Object.assign(document.createElement('span'), { className: 'n', textContent: row[0] }));
    if (off(row)) el.append(Object.assign(document.createElement('span'), { className: 'info', textContent: 'i' }));
    el.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: [...row[1]].map((m) => METHOD[m]).join('·') }));
    if (row[3]) el.append(Object.assign(document.createElement('span'), { className: 'tag g', textContent: row[3] }));
    el.onmouseenter = () => highlight(index, false);
    el.onclick = () => highlight(index, false);
    el.ondblclick = () => pick();
    return el;
  }));
  empty.hidden = shown.length > 0;
  active = -1;
  highlight(Math.max(0, shown.findIndex((row) => row[0] === selected)));
}

function pick() {
  const item = shown[active];
  if (item && !off(item)) api.scenario('pick-item', { name: item[0] });
}

api.onFeed((message) => {
  if (message.type !== 'scenario-init') return;
  items = message.items;
  order = message.grades ?? [];
  mode = message.mode === 'count' ? 'count' : 'stockpile';
  selected = message.selected ?? null;
  if (selected) {
    const row = items.find((r) => r[0] === selected);
    if (row) type = TYPES.find((t) => t !== '전체' && inType(row, t)) ?? '전체';
  }
  stockHint();
  render();
  search.focus();
});

search.oninput = () => { if (search.value.trim()) { type = '전체'; grade = null; } render(); };
document.addEventListener('keydown', (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    if (shown.length) highlight(Math.max(0, Math.min(shown.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
  } else if (event.key === 'Enter') {
    event.preventDefault();
    pick();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    if (search.value) { search.value = ''; render(); } else api.scenario('cancel');
  }
});
choose.onclick = pick;
document.querySelector('#cancel').onclick = () => api.scenario('cancel');
