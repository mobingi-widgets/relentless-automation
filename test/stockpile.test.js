// src/runner/stockpile.js - the planning cases of the first runner's test_stockpile.py, one for one (made-up stock).
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Plan, Action, Counter, ALTER_RECIPES } = require('../src/runner/stockpile');
const RECIPES = require('../src/runner/recipes.json');

const METAL = '금속 가공 시설';
const TEXTILE = '옷감 가공 시설';
const STEEL = { item: 'steel', quantity: 90, options: ['iron', 'iron-ore', 'coal'] };
const CLOTH = { item: 'cloth', quantity: 72, options: ['cloth', 'cloth-wool', 'wool'] };
const KIT_NAME = '전문 캠프파이어 키트';
const KIT = { item: 'campfire-kit', quantity: 4, options: ['branch', 'log-plus', 'stone'] };
const KIT_INPUTS = { 나뭇가지: 5, '상급 통나무+': 4, 돌멩이: 10 };
const KIT_RECIPE = { kind: 'craft', per_work: 1, inputs: KIT_INPUTS };
const WOOD = { item: 'wood-plus', quantity: 3, options: ['sap', 'wood', 'log'] };
const LEATHER = { item: 'leather-plus', quantity: 3, options: ['tannin', 'leather', 'hide'] };

const queue = (facility, display, completed, count = 7) =>
  Array.from({ length: count }, () => ({ DisplayName: display, FacilityName: facility, IsCompleted: completed }));
const C = (o = {}) => new Counter(o);
const yes = () => true;
const no = () => false;
const choose = (goals, stock, works = [], filling = false) => {
  const s = C(stock);
  return new Plan(goals, RECIPES).next(s, s, works, yes, yes, filling);
};
const same = (actual, expected) => assert.deepEqual({ ...actual }, { ...expected });

test('wait tooltip counts the shown facility\'s unfinished queue', () => {
  const works = [
    { ...queue(METAL, '강철괴', false, 1)[0], RemainingSeconds: 42 },
    { ...queue(METAL, '철괴(철 광석)', false, 1)[0], RemainingSeconds: 30 },
    { ...queue(METAL, '강철괴', true, 1)[0], RemainingSeconds: 0 },
    { ...queue(TEXTILE, '옷감+', false, 1)[0], RemainingSeconds: 200 },
  ];
  const plan = new Plan([STEEL, CLOTH], RECIPES);
  const s = C();
  assert.deepEqual(plan.taskPath(Action('wait'), s, s, works), ['강철괴 (3개) 가공 완료 대기 중 (1m)']);
  assert.deepEqual(plan.taskPath(Action('wait'), s, s, works.slice(0, 1)), ['강철괴 (3개) 가공 완료 대기 중 (42s)']);
  for (const [seconds, duration] of [[3599, '59m'], [3600, '1h'], [86399, '23h'], [86400, '1d']]) {
    works[0].RemainingSeconds = seconds;
    assert.deepEqual(plan.taskPath(Action('wait'), s, s, works.slice(0, 1)), [`강철괴 (3개) 가공 완료 대기 중 (${duration})`]);
  }
  delete works[1].RemainingSeconds;
  assert.deepEqual(plan.taskPath(Action('wait'), s, s, works), ['강철괴 (3개) 가공 완료 대기 중']);
});

test('advanced material targets plan their longest ready work first', async () => {
  const cases = [
    ['upper-leather', '상급 가죽', ['leather-plus', 'leather'], { '상급 생가죽': 15, '가죽+': 3, '타닌 가루': 8 }],
    ['upper-wood', '상급 목재', ['wood-plus', 'wood', 'log'], { '목재+': 3, '상급 통나무': 15, '나무 진액': 8 }],
    ['upper-cloth', '상급 옷감', ['cloth-plus', 'cloth'], { '옷감+': 3, '상급 양털': 15, 양털: 8 }],
    ['alloy-steel', '합금강괴', ['steel', 'iron'], { 강철괴: 3, '동 광석': 15, 석탄: 8 }],
  ];
  for (const [item, output, options, stock] of cases) same(await choose([{ item, quantity: 3, options }], stock), Action('alter', output));
});

test('upper leather counts powder for both grades and uses no hide gathering', async () => {
  const goal = { item: 'upper-leather', quantity: 3, options: ['tannin', 'leather-plus', 'leather', 'upper-hide', 'hide'] };
  const stock = C({ '타닌 가루': 5, 나뭇가지: 4 });
  const [shortage, , powder] = new Plan([goal], RECIPES).gathering(stock, stock, []);
  assert.deepEqual([Object.fromEntries(shortage), powder], [{ 나뭇가지: 1 }, 7]);
  same(await choose([goal], stock), Action('gather', '나뭇가지', 5));
  stock.set('나뭇가지', 5);
  same(await choose([goal], stock), Action('decompose', '타닌 가루', 7));
});

test('partial queue waits without parallel work and refills before departure', async () => {
  const works = [...queue(METAL, '강철괴', false, 6), ...queue(METAL, '철괴(철 광석)', true, 1)];
  // nothing to gather (no options): the finished one is collected now (user 12-01; was: wait behind the live ones)
  same(await choose([{ ...STEEL, options: [] }], { 석탄: 4 }, works, true), Action('collect', '철괴(철 광석)'));
  same(await choose([STEEL], { 석탄: 4 }, works, true), Action('collect', '철괴(철 광석)'));
  // a full queue (6 live + 1 finished): collected first even with gathering to do (user 12-11)
  same(await choose([STEEL], { '철 광석': 10 }, works, true), Action('collect', '철괴(철 광석)'));
});

test('live gather ignores partial queues except output needed for crafting', async () => {
  const works = [...queue(METAL, '철괴(철 광석)', false, 6), ...queue(METAL, '강철괴', true, 1)];
  const stock = C({ 석탄: 12 });
  const pick = (plan) => plan.next(stock, stock, works, yes, yes, false, yes, false, true);
  same(await pick(new Plan([STEEL], RECIPES)), Action('gather', '철 광석'));
  const recipes = { ...RECIPES, [KIT_NAME]: { kind: 'craft', inputs: { 강철괴: 3 }, per_work: 1 } };
  stock.set('강철괴', 90);
  same(await pick(new Plan([STEEL, { ...KIT, quantity: 1 }], recipes)), Action('collect', '강철괴'));
});

test('dry queue without refill does not interrupt an unfinished gather', async () => {
  const plan = new Plan([{ ...STEEL, quantity: 3 }, WOOD], RECIPES);
  const empty = C();
  const action = await plan.next(empty, empty, queue(METAL, '강철괴', true, 1), yes, yes, false, null, false, true);
  assert.equal(action.kind, 'gather');
});

test('optimized logs route through colhen and report the goal chain', async () => {
  const plan = new Plan([{ ...WOOD, quantity: 9, gatherModes: { log: 'optimal' } }], RECIPES);
  const stock = C({ '나무 진액': 12 });
  same(await plan.next(stock, stock, [], no, yes), Action('gather', '상급 통나무+', 1, '통나무', 'via'));
  const action = await plan.next(stock, stock, [], no, yes, false, null, true);
  same(action, Action('gather', '통나무', 0, '통나무', 'colhen'));
  assert.deepEqual(plan.taskPath(action, stock, stock, []), ['목재+ (0/9개) 가공', '목재 (0/9개) 가공', '통나무 (0/30개) 채집 중']);
});

// user 12-05: a goal (held/goal), a material on the way (held/needed), a gather (usable now/aim), what runs now its amount
test('the task path says held against goal and need, and a craft in flight what it made', () => {
  const plan = new Plan([{ ...WOOD, quantity: 2000 }], RECIPES);
  const s = C({ '목재+': 1240, '나무 진액': 400, 목재: 120 });
  assert.deepEqual(plan.taskPath(Action('alter', '목재'), s, s, []), ['목재+ (1,240/2,000개) 가공', '목재 (3개) 가공 등록 중']);
  // 760 short: 254 works of 3 목재 = 762; (762 - 120) / 3 -> 214 works of 10 통나무 = 2,140
  assert.deepEqual(plan.taskPath(Action('gather', '통나무'), s, s, []), ['목재+ (1,240/2,000개) 가공', '목재 (120/762개) 가공', '통나무 (0/2,140개) 채집 중']);
  // a gather with an aim of its own counts to it
  const logs = C({ ...Object.fromEntries(s), 통나무: 900 });
  assert.deepEqual(plan.taskPath(Action('gather', '통나무', 2500), logs, logs, []).at(-1), '통나무 (900/2,500개) 채집 중');
  const kit = new Plan([{ ...KIT, quantity: 2000 }], { ...RECIPES, [KIT_NAME]: KIT_RECIPE });
  const k = C({ [KIT_NAME]: 200 });
  const craft = Action('craft', KIT_NAME, 1800);
  assert.deepEqual(kit.taskPath(craft, k, k, []), [`${KIT_NAME} (1,800개) 제작 중`]);
  assert.deepEqual(kit.taskPath(craft, k, k, [], 540), [`${KIT_NAME} (540/1,800개) 제작 중`]);
  // a great success's extra output goes past the amount: shown as it is
  assert.deepEqual(kit.taskPath(craft, k, k, [], 1834), [`${KIT_NAME} (1,834/1,800개) 제작 중`]);
});

test('sap can be gathered directly or with useful logs', async () => {
  same(await choose([WOOD], { 통나무: 9 }), Action('gather', '나무 진액'));
  const optimal = { ...WOOD, gatherModes: { sap: 'optimal' } };
  same(await choose([optimal], { 통나무: 9 }), Action('gather', '통나무', 10, '나무 진액'));
  same(await choose([optimal], { 목재: 3, 통나무: 0 }), Action('gather', '통나무', 10, '나무 진액'));
});

test('tannin uses branches and reserves campfire stock', async () => {
  same(await choose([LEATHER], { 나뭇가지: 2 }), Action('gather', '나뭇가지', 3));
  const stock = C({ 가죽: 3, 나뭇가지: 20, '상급 통나무+': 16, 돌멩이: 40 });
  const plan = new Plan([LEATHER, KIT], { ...RECIPES, [KIT_NAME]: KIT_RECIPE });
  const pick = () => plan.next(stock, stock, [], yes, yes);
  same(await pick(), Action('gather', '나뭇가지', 23));
  stock.set('나뭇가지', 23);
  same(await pick(), Action('decompose', '타닌 가루', 4));
  stock.set('타닌 가루', 4);
  same(await pick(), Action('alter', '가죽+'));
});

test('held hide can be processed and never gathered', async () => {
  same(await choose([LEATHER], { 생가죽: 10, '타닌 가루': 4 }), Action('alter', '가죽'));
  same(await choose([LEATHER], { '타닌 가루': 4 }), Action('stalled'));
  same(await choose([{ ...LEATHER, gatherModes: { tannin: 'optimal' } }], {}), Action('gather', '상급 통나무+', 0, '나뭇가지'));
});

test('progress weighs goals equally and caps each at completion', () => {
  const plan = new Plan([STEEL, CLOTH], RECIPES);
  assert.equal(plan.progress(C({ 강철괴: 120, '옷감+': 36 })), 75);
  assert.equal(plan.progress(C({ 강철괴: 120, '옷감+': 71 })), 99);
  assert.equal(plan.progress(C({ 강철괴: 120, '옷감+': 72 })), 100);
});

test('longest needed work goes first, then iron', async () => {
  same(await choose([STEEL], { 철괴: 3, 석탄: 4, '철 광석': 60 }, [], true), Action('alter', '강철괴'));
  same(await choose([STEEL], { '철 광석': 60 }, queue(METAL, '강철괴', false, 1), true), Action('alter', '철괴(철 광석)'));
});

test('fill seven slots with steel then iron before gathering', async () => {
  const stock = C({ 철괴: 9, 석탄: 12, '철 광석': 40 });
  const works = [];
  const names = [];
  const plan = new Plan([STEEL], RECIPES);
  for (let i = 0; i < 7; i += 1) {
    const action = await plan.next(stock, stock, works, yes, yes, true);
    assert.equal(action.kind, 'alter');
    names.push(action.name);
    stock.subtract(RECIPES[action.name === '철괴(철 광석)' ? '철괴' : action.name].inputs);
    works.push(...queue(METAL, action.name, false, 1));
  }
  assert.deepEqual(names, [...Array(3).fill('강철괴'), ...Array(4).fill('철괴(철 광석)')]);
  assert.equal((await plan.next(stock, stock, works, yes, yes, true)).kind, 'gather');
});

test('any dry facility can interrupt even when another is full and running', async () => {
  const works = [...queue(METAL, '강철괴', false), ...queue(TEXTILE, '옷감+', true)];
  const stock = { 옷감: 40, 양털: 68 };
  same(await choose([STEEL, CLOTH], stock, works), Action('collect', '옷감+'));
  same(await choose([STEEL, CLOTH], stock, works.slice(0, 7)), Action('alter', '옷감+'));
});

test('dry work that cannot refill does not interrupt gathering', async () => {
  same(await choose([STEEL], {}, queue(METAL, '강철괴', true, 6)), Action('gather', '철 광석'));
  same(await choose([STEEL], {}, queue(METAL, '강철괴', false)), Action('gather', '철 광석'));
  // a full queue of finished works: collected first (user 12-11)
  same(await choose([STEEL], {}, queue(METAL, '강철괴', true)), Action('collect', '강철괴'));
});

test('banked and queued materials prevent unnecessary gathering', async () => {
  const goal = { ...STEEL, quantity: 9 };
  same(await choose([goal], { 철괴: 9, 석탄: 12 }), Action('alter', '강철괴'));
  same(await choose([goal], {}, queue(METAL, '강철괴', false, 3)), Action('wait'));
  same(await choose([goal], {}, queue(METAL, '강철괴', true, 3)), Action('collect', '강철괴'));
});

test('crafting waits for the whole goal deficit', async () => {
  const plan = new Plan([KIT], { ...RECIPES, [KIT_NAME]: KIT_RECIPE });
  const stock = C({ [KIT_NAME]: 1, 나뭇가지: 15, '상급 통나무+': 12, 돌멩이: 29 });
  same(await plan.next(stock, stock, [], yes, yes, false, yes), Action('gather', '돌멩이'));
  stock.set('돌멩이', 30);
  same(await plan.next(stock, stock, [], yes, yes, false, yes), Action('craft', KIT_NAME, 3));
});

test('legacy gear part option never gathers but held parts are usable', async () => {
  const name = '마법 유탄 부품';
  const parts = '분해된 장비 부품';
  const plan = new Plan([{ item: 'grenade-part', quantity: 5, options: ['gear-part'] }], { [name]: { kind: 'craft', per_work: 5, inputs: { [parts]: 50 } } });
  const stock = C({ [parts]: 49 });
  same(await plan.next(stock, stock, [], no, yes, false, yes), Action('stalled'));
  stock.set(parts, 50);
  same(await plan.next(stock, stock, [], no, yes, false, yes), Action('craft', name, 1));
});

test('crafting claims and uses intermediates from both facilities', async () => {
  const name = '마법 유탄 부품';
  const plan = new Plan([{ item: 'grenade-part', quantity: 5, options: [] }],
    { ...RECIPES, [name]: { kind: 'craft', per_work: 5, inputs: { 강철괴: 3, '옷감+': 3 } } });
  const stock = C({ 철괴: 3, 석탄: 4, 옷감: 3, 양털: 4 });
  const pick = (works = []) => plan.next(stock, stock, works, yes, yes, false, yes);
  same(await pick(), Action('alter', '강철괴'));
  same(await pick(queue(METAL, '강철괴', false, 1)), Action('alter', '옷감+'));
  const bothDone = [...queue(METAL, '강철괴', true, 1), ...queue(TEXTILE, '옷감+', true, 1)];
  same(await pick(bothDone), Action('collect', '강철괴'));
  stock.set('강철괴', 3);
  same(await pick(bothDone.slice(1)), Action('collect', '옷감+'));
  stock.set('옷감+', 3);
  same(await pick(), Action('craft', name, 1));
});

test('stones gather only scenario materials and raise the reserve tier', async () => {
  const kit = { ...KIT, gatherModes: { stone: 'optimal' } };
  const recipes = { ...RECIPES, [KIT_NAME]: KIT_RECIPE };
  const plan = new Plan([kit, { ...STEEL, quantity: 9 }], recipes);
  const stock = C({ '상급 통나무+': 16, 나뭇가지: 20, 석탄: 12, '철 광석': 29 });
  const pick = (p = plan) => p.next(stock, stock, [], no, yes);
  same(await pick(), Action('gather', '철 광석', 30, '돌멩이'));
  stock.update({ '철 광석': 1 });
  same(await pick(), Action('gather', '철 광석', 60, '돌멩이'));
  stock.update({ '철 광석': 30, 석탄: 12 });
  same(await pick(), Action('gather', '철 광석', 90, '돌멩이'));
  same(await pick(new Plan([kit], recipes)), Action('stalled', '돌멩이'));
});

test('branches use needed logs first, then excess or colhen', async () => {
  const stock = C({ '상급 통나무+': 12, 돌멩이: 40 });
  const pick = (mode, atColhen = false) => new Plan([{ ...KIT, gatherModes: { branch: mode } }], { ...RECIPES, [KIT_NAME]: KIT_RECIPE })
    .next(stock, stock, [], no, yes, false, null, atColhen);
  same(await pick('optimal'), Action('gather', '상급 통나무+', 16, '나뭇가지'));
  same(await pick('fast'), Action('gather', '상급 통나무+', 16, '나뭇가지'));
  stock.set('상급 통나무+', 16);
  same(await pick('optimal'), Action('gather', '상급 통나무+', 32, '나뭇가지'));
  same(await pick('fast'), Action('gather', '상급 통나무+', 17, '나뭇가지', 'via'));
  same(await pick('fast', true), Action('gather', '통나무', 0, '나뭇가지', 'colhen'));
  same(await pick('direct'), Action('gather', '나뭇가지'));
});

test('the alter recipes in the app match the built-in ones they extend', () => {
  for (const name of Object.keys(ALTER_RECIPES)) assert.ok(!RECIPES[name], `${name} is not duplicated`);
});

// user 12-01: finished works behind live ones are left only while there is gathering to do (a trip saved); "gathering to
// do" = a gather running (gatheringActive) or the plan's next gather (gatherAction) - otherwise collect now, full or not
test('finished works behind live ones in a full queue: collected first, gathering planned or not (user 12-11)', async () => {
  const works = [...queue(METAL, '강철괴', false, 6), ...queue(METAL, '철괴(철 광석)', true, 1)];
  for (const filling of [false, true]) {
    same(await choose([STEEL], { '철 광석': 10 }, works, filling), Action('collect', '철괴(철 광석)'));
  }
});

test('finished works behind live ones: nothing to gather -> collected now, full queue or not', async () => {
  const plan = new Plan([{ ...STEEL, quantity: 300 }], RECIPES);
  const s = C({ 철괴: 30, 석탄: 30 });
  for (const count of [6, 3]) {
    const works = [...queue(METAL, '강철괴', false, count), ...queue(METAL, '강철괴', true, 1)];
    same(await plan.next(s, s, works, yes, no, false), Action('collect', '강철괴'));
  }
});

test('finished works behind live ones: a gather running -> no collect from them (checked again after the gather)', async () => {
  const plan = new Plan([STEEL], RECIPES);
  const s = C({ '철 광석': 10 });
  const works = [...queue(METAL, '강철괴', false, 6), ...queue(METAL, '철괴(철 광석)', true, 1)];
  assert.notEqual((await plan.next(s, s, works, yes, yes, false, null, false, true)).kind, 'collect');
});
