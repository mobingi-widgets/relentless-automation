// any catalog item (user 12-07): the goal window's recipe tree (src/goal-tree.js), the plan for a catalog item's goal
// (the same as the legacy item's where they overlap), and 횟수 수행 goals on a fake connector. Made-up stock.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const goalTree = require('../src/goal-tree');
const catalog = require('../src/catalog.json');
const model = require('../src/scenario-model');
const { Plan, Counter } = require('../src/runner/stockpile');
const { Runner, Flag, makePlan } = require('../src/runner/runner');
const { MMError, GameError } = require('../src/runner/connector');
const RECIPES = require('../src/runner/recipes.json');

const PREFER = { 철괴: '철괴(철 광석)' };
const METAL = '금속 가공 시설';
const WING = '정령의 날개';
const quiet = () => {};
const start = (api, plan, budget, emit = quiet) => Runner.start(api, plan, budget, new Flag(), new Flag(), emit,
  { poll: 5, retryCharged: [1, 2, 3], retryFree: 1, weightPoll: 1, recheck: 1 });

test('the recipe tree: each material once at its shallowest depth, 가공 before craft, the unmade ones disabled', () => {
  const ix = goalTree.index(catalog, PREFER);
  assert.deepEqual(goalTree.options(ix, '강철괴', 'alter').map((o) => o.id), ['a:철괴', 'g:철 광석', 'g:석탄']);
  assert.deepEqual(goalTree.options(ix, '합금강괴', 'alter').map((o) => [o.id, o.parent ?? null]),
    [['a:강철괴', null], ['a:철괴', 'a:강철괴'], ['g:철 광석', 'a:철괴'], ['g:동 광석', null], ['g:석탄', null]]);
  // the other 철괴 work
  assert.deepEqual(goalTree.recipesOf(ix, '철괴', 'alter').map((r) => r.label), ['철괴(철 광석)', '철괴(광석)', '철괴']);      // the last: 대량 가공
  assert.deepEqual(goalTree.options(ix, '철괴', 'alter', 1).map((o) => o.id), ['g:광석']);
  assert.deepEqual(goalTree.options(ix, '철 광석', 'gather'), []);
  const sword = goalTree.options(ix, '크레센트 엣지소드S', 'craft');
  assert.ok(sword.some((o) => o.id === 'a:합금강괴'));
  assert.ok(sword.every((o) => !o.disabled || (o.id.startsWith('x:') && o.label.endsWith('(채집 불가)'))));
  // a child is saved only under its chosen parent
  assert.deepEqual(goalTree.chosen(goalTree.options(ix, '합금강괴', 'alter'), ['a:철괴', 'g:철 광석', 'g:석탄']), ['g:석탄']);
});

test('the catalog: every legacy item is there, equipment marked, grades in the game\'s words', () => {
  const names = new Map(catalog.items.map((row) => [row[0], row]));
  for (const { label } of Object.values(model.ITEMS)) assert.ok(names.has(label), label);
  assert.equal(names.get('크레센트 엣지소드S')[4], 1);
  assert.equal(names.get('강철괴')[4], 0);
  for (const row of catalog.items) assert.ok(catalog.grades.includes(row[3]), row.join('|'));
});

test('a catalog item\'s goal plans as the legacy item it matches', async () => {
  const legacy = new Plan([{ type: 'stockpile', item: 'steel', quantity: 90, options: ['iron', 'iron-ore', 'coal'] }], RECIPES);
  const generic = new Plan([{ type: 'stockpile', item: '강철괴', method: 'alter', quantity: 90,
    options: ['a:철괴', 'g:철 광석', 'g:석탄'] }], RECIPES);
  const yes = async () => true;
  for (const held of [{}, { 철괴: 3, 석탄: 4 }, { '철 광석': 40, 석탄: 30 }, { 강철괴: 90 }]) {
    const stock = new Counter(held);
    const args = [stock, new Counter(held), [], yes, yes];
    assert.deepEqual(await generic.next(...args), await legacy.next(...args), JSON.stringify(held));
  }
});

test('goals: a count goal keeps method, recipe and options; its line says 회 or 개', () => {
  const g = model.goal({ type: 'count', item: '크레센트 엣지소드S', method: 'craft', quantity: 3, options: ['a:합금강괴', 'bad'], recipe: 1 });
  assert.deepEqual(g, { type: 'count', item: '크레센트 엣지소드S', method: 'craft', quantity: 3, options: ['a:합금강괴'], recipe: 1 });
  assert.equal(model.label(g), '크레센트 엣지소드S 3회 제작');
  assert.equal(model.label({ ...g, method: 'alter', item: '강철괴' }), '강철괴 3회 가공');
  assert.equal(model.label({ ...g, method: 'gather', item: '철 광석' }), '철 광석 3개 채집');
  assert.equal(model.label({ type: 'stockpile', item: '동 광석', method: 'gather', quantity: 50, options: [] }), '동 광석 50개 비축');
  // equipment is count-only (user 12-07); the item and its method come from the catalog
  assert.throws(() => model.goal({ ...g, type: 'stockpile' }), /비축 목표로 고를 수 없습니다/);
  assert.throws(() => model.goal({ ...g, method: 'gather' }), /만들 수 없는/);
  assert.throws(() => model.goal({ ...g, item: '없는 아이템' }), /만들 수 없는/);
  // done: kept for a count goal (at most the quantity), never for a stockpile one
  assert.equal(model.goal({ ...g, done: 2 }).done, 2);
  assert.equal(model.goal({ ...g, done: 9 }).done, 3);
  assert.equal('done' in model.goal({ ...g, done: 0 }), false);
  assert.equal('done' in model.goal({ type: 'stockpile', item: '동 광석', method: 'gather', quantity: 50, options: [], done: 5 }), false);
});

class Fake {
  constructor(stock) {
    this.WING = WING;
    this.MMError = MMError;
    this.GameError = GameError;
    this.stock = new Counter(stock);
    this.paid = 0;
    this.works = [];
    this.commands = [];
  }
  async who() { return '1000|test'; }
  payloadList(data) { return Array.isArray(data) ? data : null; }
  async call(command, body = null) {
    if (command === 'get_activity') return {};
    if (command === 'get_currencies') return [{ DisplayName: WING, Amount: 500 - this.paid * 5 }];
    if (command === 'get_items') return [...this.stock].map(([name, count]) => ({ DisplayName: name, Count: count, Location: 'account_storage' }));
    if (command === 'get_altering_works') return this.works;
    if (command === 'get_inventory') return { CurrentInventoryWeight: 10, MaxInventoryWeight: 100 };
    if (command === 'get_alterable_items') return [{ DisplayName: body, Alterable: this.works.length < 7 }];
    if (command === 'get_gatherable_items') return [{ DisplayName: body, ToolOk: true }];
    if (command === 'get_craftable_items') {
      return [{ DisplayName: body, Craftable: true, ProducedPerCraft: 1, Ingredients: [{ DisplayName: '합금강괴', Required: 2, Owned: 0 }] }];
    }
    this.commands.push([command, body?.displayName, body?.craftCount].filter((v) => v !== undefined));
    this.paid += 1;
    if (command === 'execute_crafting') {
      // equipment: not in get_items - the stock read never sees it
      this.stock.add('합금강괴', -2 * body.craftCount);
      return { result: 'completed', craftCount: body.craftCount };
    }
    if (command === 'execute_altering') {
      this.works.push({ DisplayName: body.displayName, FacilityName: METAL, IsCompleted: false });
      return { result: 'started' };
    }
    if (command === 'execute_gathering') { this.stock.add(body.displayName, 30); return { result: 'completed', gained: 30 }; }
    throw new Error(command);
  }
}

test('횟수 수행: equipment crafts counted from the calls, not the stock', async () => {
  const api = new Fake({ 합금강괴: 20 });
  const goal = { type: 'count', item: '크레센트 엣지소드S', method: 'craft', quantity: 3, options: [] };
  const runner = await start(api, await makePlan(api, [goal], RECIPES), 50);
  assert.equal(await runner.run(), '목표를 달성했습니다.');
  assert.deepEqual(api.commands, [['execute_crafting', '크레센트 엣지소드S', 3]]);
  assert.equal(api.stock.get('합금강괴'), 14);
});

test('횟수 수행: 가공 ends at registering the works, held stock and queued works aside', async () => {
  const api = new Fake({ 철괴: 30, 석탄: 40, 강철괴: 500 });
  api.works = [{ DisplayName: '강철괴', FacilityName: METAL, IsCompleted: false }];
  const goal = { type: 'count', item: '강철괴', method: 'alter', quantity: 2, options: [] };
  const runner = await start(api, await makePlan(api, [goal], RECIPES), 50);
  assert.equal(await runner.run(), '목표를 달성했습니다.');
  assert.deepEqual(api.commands, [['execute_altering', '강철괴'], ['execute_altering', '강철괴']]);
});

test('횟수 수행: gathering counts the rise over what was held; a catalog work for an item outside recipes.json', async () => {
  const api = new Fake({ '동 광석': 500 });
  const runner = await start(api, await makePlan(api, [{ type: 'count', item: '동 광석', method: 'gather', quantity: 50, options: [] }], RECIPES), 50);
  assert.equal(await runner.run(), '목표를 달성했습니다.');
  assert.deepEqual(api.commands, [['execute_gathering', '동 광석'], ['execute_gathering', '동 광석']]);
  const plan = await makePlan(api, [{ type: 'stockpile', item: '철괴', method: 'alter', quantity: 9, options: [], recipe: 1 }], RECIPES);
  assert.deepEqual(plan.recipes.철괴, { inputs: { 광석: 20 }, per_work: 3, seconds: plan.recipes.철괴.seconds, facility: METAL, work: '철괴(광석)' });
});

test('횟수 수행 goes on from the runs before; each change is said to the app; the tooltip says n/N', async () => {
  const api = new Fake({ 합금강괴: 20, '동 광석': 500 });
  const told = [];
  const emit = (state, text, data) => { if (state === 'count') told.push(...data.counts.map((c) => `${c.item} ${c.done}`)); };
  const sword = { type: 'count', item: '크레센트 엣지소드S', method: 'craft', quantity: 5, options: [], done: 3 };
  const ore = { type: 'count', item: '동 광석', method: 'gather', quantity: 50, options: [], done: 30 };
  const plan = await makePlan(api, [sword, ore], RECIPES);
  const runner = await start(api, plan, 50, emit);
  const snapshot = await runner.snapshot();
  assert.deepEqual(plan.taskPath({ kind: 'craft', name: '크레센트 엣지소드S', count: 2, byproduct: '', route: '' }, ...snapshot),
    ['크레센트 엣지소드S (3/5회) 제작 중']);
  assert.deepEqual(plan.taskPath({ kind: 'gather', name: '동 광석', count: 0, byproduct: '', route: '' }, ...snapshot),
    ['동 광석 (30/50개) 채집 중']);
  assert.equal(await runner.run(), '목표를 달성했습니다.');
  assert.deepEqual(api.commands, [['execute_crafting', '크레센트 엣지소드S', 2], ['execute_gathering', '동 광석']]);
  assert.deepEqual(told, ['크레센트 엣지소드S 3', '동 광석 30', '크레센트 엣지소드S 5', '동 광석 60']);
});

test('a stockpile goal in the run: the end says 비축 as before', async () => {
  const api = new Fake({ 합금강괴: 20, 강철괴: 100 });
  const plan = await makePlan(api, [{ type: 'count', item: '크레센트 엣지소드S', method: 'craft', quantity: 1, options: [] },
    { type: 'stockpile', item: 'steel', quantity: 90, options: [] }], RECIPES);
  assert.equal(await (await start(api, plan, 50)).run(), '비축 목표를 달성했습니다.');
});
