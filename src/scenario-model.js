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

function defaults() {
  return { selected: 'steel-stock', entries: [
    { id: 'steel-stock', name: '강철괴 800 비축', goals: [{ type: STOCK, item: 'steel', quantity: 800, options: [] }] },
    { id: 'cloth-stock', name: '옷감+ 72개 비축', goals: [{ type: STOCK, item: 'cloth', quantity: 72, options: [] }] },
  ] };
}

function goal(input) {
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
    return { id: entry.id, name, goals: entry.goals.map(goal) };
  });
  if (!ids.has(input.selected)) throw new Error('사용할 시나리오를 선택하세요.');
  return { selected: input.selected, entries };
}

const activeGoals = (entry) => entry?.goals.filter((goal) => goal.enabled !== false) ?? [];

module.exports = { STOCK, ITEMS, defaults, goal, validate, activeGoals };
