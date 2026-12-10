'use strict';

const STOCK = 'stockpile';
const BRANCH_MODES = ['direct', 'optimal', 'fast'];
const SAP = { id: 'sap', label: '나무 진액 부족분 채집', material: '나무 진액', modes: ['direct', 'optimal'] };
const LOG = { id: 'log', label: '통나무 부족분 채집', parent: 'wood', material: '통나무', modes: ['direct', 'optimal'] };
const TANNIN = { id: 'tannin', label: '타닌 가루용 나뭇가지 부족분 채집', material: '나뭇가지', modes: BRANCH_MODES };
const HIDE = { id: 'hide', label: '생가죽 (채집 불가)', parent: 'leather', disabled: true };
const TANNIN_NOTE = '타닌 가루는 채집한 나뭇가지를 직접 분해해 확보합니다.';
const ITEMS = {
  steel: { label: '강철괴', options: [
    { id: 'coal', label: '석탄 부족분 채집' },
    { id: 'iron', label: '철괴 부족분 가공' },
    { id: 'iron-ore', label: '철 원석 부족분 채집', parent: 'iron' },
  ] },
  cloth: { label: '옷감+', options: [
    { id: 'wool', label: '양털 부족분 채집' },
    { id: 'cloth', label: '옷감 부족분 가공' },
    { id: 'cloth-wool', label: '옷감에 필요한 양털 부족분 채집', parent: 'cloth' },
  ] },
  'wood-plus': { label: '목재+', options: [
    SAP,
    { id: 'wood', label: '목재 부족분 가공' },
    LOG,
  ] },
  'leather-plus': { label: '가죽+', note: TANNIN_NOTE, options: [
    TANNIN,
    { id: 'leather', label: '가죽 부족분 가공' },
    HIDE,
  ] },
  'upper-leather': { label: '상급 가죽', note: TANNIN_NOTE, options: [
    { id: 'upper-hide', label: '상급 생가죽 (채집 불가)', disabled: true },
    TANNIN,
    { id: 'leather-plus', label: '가죽+ 부족분 가공' },
    { id: 'leather', label: '가죽 부족분 가공', parent: 'leather-plus' },
    HIDE,
  ] },
  'upper-wood': { label: '상급 목재', options: [
    { id: 'upper-log', label: '상급 통나무 부족분 채집' },
    SAP,
    { id: 'wood-plus', label: '목재+ 부족분 가공' },
    { id: 'wood', label: '목재 부족분 가공', parent: 'wood-plus' },
    LOG,
  ] },
  'upper-cloth': { label: '상급 옷감', options: [
    { id: 'upper-wool', label: '상급 양털 부족분 채집' },
    { id: 'wool', label: '양털 부족분 채집' },
    { id: 'cloth-plus', label: '옷감+ 부족분 가공' },
    { id: 'cloth', label: '옷감 부족분 가공', parent: 'cloth-plus' },
  ] },
  'alloy-steel': { label: '합금강괴', options: [
    { id: 'copper', label: '동 광석 부족분 채집' },
    { id: 'coal', label: '석탄 부족분 채집' },
    { id: 'steel', label: '강철괴 부족분 가공' },
    { id: 'iron', label: '철괴 부족분 가공', parent: 'steel' },
    { id: 'iron-ore', label: '철 원석 부족분 채집', parent: 'iron' },
  ] },
  'campfire-kit': { label: '전문 캠프파이어 키트', craft: true, options: [
    { id: 'branch', label: '나뭇가지 부족분 채집', material: '나뭇가지', modes: BRANCH_MODES },
    { id: 'log-plus', label: '상급 통나무+ 부족분 채집' },
    { id: 'stone', label: '돌멩이 부족분 채집', material: '돌멩이', modes: ['direct', 'optimal'] },
  ] },
  'grenade-part': { label: '마법 유탄 부품', craft: true, stockOnly: '협곡의 마나석·연금술 부스러기', options: [
    { id: 'gear-part', label: '분해된 장비 부품 (채집 불가)', disabled: true },
    { id: 'mana-herb', label: '마나 허브 부족분 채집' },
  ] },
};

// A new install starts with no scenario (user 12-10); the two examples are offered in the settings window's empty list.
// Someone who used an older version without ever saving keeps them as they were (main.js: no migration).
const examples = () => [
  { id: 'steel-stock', name: '강철괴 800 비축', goals: [{ type: STOCK, item: 'steel', quantity: 800, options: [] }] },
  { id: 'cloth-stock', name: '옷감+ 72개 비축', goals: [{ type: STOCK, item: 'cloth', quantity: 72, options: [] }] },
];
const defaults = () => ({ selected: null, entries: [] });
const legacyDefaults = () => ({ selected: 'steel-stock', entries: examples() });

// Any other item the connector can make or gather (user 12-07): goal.item = its name, method = how the goal makes it
// (craft / alter / gather), options = the materials to source when short, "c:<name>" craft · "a:<name>" 가공 ·
// "g:<name>" gather (the goal window builds them from the catalog's recipe tree; the plan checks them again),
// recipe = which of a name's crafting recipes (several share a name - the connector's order). 횟수 수행 (COUNT) goals
// count what the run itself does: crafts made, 가공 works registered, items gathered - no stock reading, so they work for
// equipment too (the stock read cannot see equipment).
const COUNT = 'count';
const MASS = 'mass';
const METHODS = ['craft', 'alter', 'gather'];
const OPTION = /^[cag]:\S/u;
const MAX_NAME = 60;
// eslint-disable-next-line no-control-regex
const isName = (name) => typeof name === 'string' && name.length <= MAX_NAME && !!name.trim() && name === name.trim() && !/[\u0000-\u001f]/u.test(name);

// name -> [methods, equip] of src/catalog.json, read when first needed
let known = null;
const catalogRow = (name) => (known ??= new Map(require('./catalog.json').items.map((row) => [row[0], [row[1], row[4]]]))).get(name);

// 아이템 양산 (MASS, user 12-10): make as many as the stock allows - no quantity, no gathering (options "c:" / "a:" only),
// done counted as 횟수 수행. Always at the end of a scenario's list (validate moves them there), several allowed, run in
// list order (each from what the ones before left).
// On disk (stored) a mass goal is a disabled 1-count goal with the real values beside it, so an older version (1.9.0,
// which throws on a type it does not know and then keeps its default scenarios) still reads the whole list - it shows
// "<item> 1회 제작" unchecked; if it saves, the mass fields are dropped and the line stays a disabled count goal.
function massGoal(input) {
  if (!isName(input.item) || Object.hasOwn(ITEMS, input.item) || !['craft', 'alter'].includes(input.method) || !Array.isArray(input.options)) {
    throw new Error('양산할 아이템을 고르세요.');
  }
  const row = catalogRow(input.item);
  if (!row || !row[0].includes(input.method[0])) throw new Error(`${input.item}: 이 방식으로 만들 수 없는 아이템입니다.`);
  const options = [...new Set(input.options.filter((o) => typeof o === 'string' && /^[ca]:\S/u.test(o) && isName(o.slice(2))))];
  const recipe = Number.isSafeInteger(input.recipe) && input.recipe > 0 && input.recipe < 100 ? input.recipe : 0;
  const done = input.type === MASS ? input.done : input.massDone;
  const off = input.type === MASS ? input.enabled === false : input.massOff === true;
  return { type: MASS, item: input.item, method: input.method, options, ...(recipe && { recipe }),
    ...(Number.isSafeInteger(done) && done > 0 && { done }), ...(off && { enabled: false }) };
}

const stored = (state) => ({ ...state, entries: state.entries.map((entry) => ({ ...entry, goals: entry.goals.map((g) => (g.type !== MASS ? g
  : { type: COUNT, mass: true, item: g.item, method: g.method, quantity: 1, options: g.options, ...(g.recipe && { recipe: g.recipe }),
    enabled: false, ...(g.done && { massDone: g.done }), ...(g.enabled === false && { massOff: true }) })) })) });

function anyItem(input) {
  if (![STOCK, COUNT].includes(input?.type) || !isName(input.item) || Object.hasOwn(ITEMS, input.item) || !METHODS.includes(input.method) ||
      !Number.isSafeInteger(input.quantity) || input.quantity < 1 || !Array.isArray(input.options)) {
    throw new Error(input?.type === COUNT ? '품목과 1 이상의 횟수를 입력하세요.' : '품목과 1 이상의 목표 수량을 입력하세요.');
  }
  const row = catalogRow(input.item);
  if (!row || !row[0].includes(input.method[0])) throw new Error(`${input.item}: 이 방식으로 만들 수 없는 아이템입니다.`);
  if (input.type === STOCK && row[1]) throw new Error('장비는 개수를 셀 수 없어 비축 목표로 고를 수 없습니다.');
  const options = [...new Set(input.options.filter((o) => typeof o === 'string' && OPTION.test(o) && isName(o.slice(2))))];
  const recipe = Number.isSafeInteger(input.recipe) && input.recipe > 0 && input.recipe < 100 ? input.recipe : 0;
  // 횟수 수행: done = what the runs so far did (crafts / works / items), kept so a stopped run goes on from there (user
  // 12-07); a goal applied anew from the goal window has none - from 0
  const done = input.type === COUNT && Number.isSafeInteger(input.done) && input.done > 0 ? Math.min(input.done, input.quantity) : 0;
  return { type: input.type, item: input.item, method: input.method, quantity: input.quantity, options,
    ...(recipe && { recipe }), ...(done && { done }), ...(input.enabled === false && { enabled: false }) };
}

// the goal list's line in two parts (user 12-10: a long name is cut, the kind - "양산", "800개 비축", … - always shows)
function labelParts(goal) {
  const name = ITEMS[goal.item]?.label ?? goal.item;
  if (goal.type === MASS) return [name, '양산'];
  const n = goal.quantity.toLocaleString('ko-KR');
  if (goal.type !== COUNT) return [name, `${n}개 비축`];
  return [name, goal.method === 'gather' ? `${n}개 채집` : `${n}회 ${goal.method === 'craft' ? '제작' : '가공'}`];
}

// the goal list's line (and the agent channel's label)
const label = (goal) => labelParts(goal).join(' ');

function goal(input) {
  if (input?.type === MASS || (input?.type === COUNT && input.mass === true)) return massGoal(input);
  if (input?.type === COUNT || (input?.type === STOCK && !Object.hasOwn(ITEMS, input?.item ?? ''))) return anyItem(input);
  if (input?.type !== STOCK || !Object.hasOwn(ITEMS, input.item) ||
      !Number.isSafeInteger(input.quantity) || input.quantity < 1 || !Array.isArray(input.options)) {
    throw new Error('품목과 1 이상의 목표 수량을 입력하세요.');
  }
  const selected = new Set(input.options);
  const enabled = new Set();
  const options = ITEMS[input.item].options.filter(({ id, parent, disabled }) => {
    if (disabled || !selected.has(id) || (parent && !enabled.has(parent))) return false;
    enabled.add(id);
    return true;
  });
  const gatherModes = Object.fromEntries(options.flatMap(({ id, modes }) => {
    const mode = input.gatherModes?.[id];
    return mode !== 'direct' && modes?.includes(mode) ? [[id, mode]] : [];
  }));
  return { type: STOCK, item: input.item, quantity: input.quantity, options: options.map(({ id }) => id),
    ...(Object.keys(gatherModes).length && { gatherModes }), ...(input.enabled === false && { enabled: false }) };
}

function validate(input) {
  if (!Array.isArray(input?.entries)) throw new Error('시나리오 목록을 확인하세요.');
  if (!input.entries.length && input.selected === null) return { selected: null, entries: [] };
  const ids = new Set();
  const entries = input.entries.map((entry) => {
    if (typeof entry?.id !== 'string' || !entry.id || ids.has(entry.id)) throw new Error('시나리오를 구분할 수 없습니다.');
    ids.add(entry.id);
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || !Array.isArray(entry.goals) || !entry.goals.length) throw new Error('각 시나리오에 이름과 목표를 하나 이상 설정하세요.');
    const goals = entry.goals.map(goal);
    // 양산 goals at the end, in their own order (user 12-10)
    return { id: entry.id, name, goals: [...goals.filter((g) => g.type !== MASS), ...goals.filter((g) => g.type === MASS)] };
  });
  if (!ids.has(input.selected)) throw new Error('사용할 시나리오를 선택하세요.');
  return { selected: input.selected, entries };
}

const activeGoals = (entry) => entry?.goals.filter((goal) => goal.enabled !== false) ?? [];

module.exports = { STOCK, COUNT, MASS, METHODS, ITEMS, defaults, examples, legacyDefaults, goal, label, labelParts, validate, stored, activeGoals };
