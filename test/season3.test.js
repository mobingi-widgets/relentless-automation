// season 3 (12-17): 대량 가공 and other works that share a name, queues of 2 - 8 works, execute_crafting's variant, a
// gather whose bottles run out. A fake connector (no game, no CLI). Made-up stock.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const goalTree = require('../src/goal-tree');
const catalog = require('../src/catalog.json');
const { Counter } = require('../src/runner/stockpile');
const { Runner, End, Flag, makePlan } = require('../src/runner/runner');
const { MMError, GameError } = require('../src/runner/connector');
const RECIPES = require('../src/runner/recipes.json');

const METAL = '금속 가공 시설';
const WOOD = '목재 가공 시설';
const WING = '정령의 날개';
const start = (api, plan, budget, o = {}) => Runner.start(api, plan, budget, o.stop ?? new Flag(), new Flag(), () => {},
  { poll: 1, retryCharged: [1, 2, 3], retryFree: 1, weightPoll: 1, recheck: 1 });

class Game {
  // room: how many works a facility holds; alterable / craftable: the rows the two lists answer
  constructor(stock, { room = 8, alterable = null, craftable = [] } = {}) {
    Object.assign(this, { WING, MMError, GameError, stock: new Counter(stock), room, rowsOf: alterable, craftable, paid: 0, works: [], sent: [], asked: 0 });
  }
  async who() { return '1000|test'; }
  payloadList(data) { return Array.isArray(data) ? data : null; }
  async call(command, body = null) {
    if (command === 'get_activity') return {};
    if (command === 'get_currencies') return [{ DisplayName: WING, Amount: 5000 - this.paid * 5 }];
    if (command === 'get_items') return [...this.stock].map(([name, count]) => ({ DisplayName: name, Count: count, Location: 'account_storage' }));
    if (command === 'get_altering_works') return this.works;
    if (command === 'get_inventory') return { CurrentInventoryWeight: 10, MaxInventoryWeight: 100 };
    if (command === 'get_gatherable_items') return [{ DisplayName: body, ToolOk: true }];
    if (command === 'get_craftable_items') return this.craftable;
    if (command === 'get_alterable_items') {
      this.asked += 1;
      if (this.works.length >= this.room) return [{ DisplayName: body, Alterable: false, ProducedPerWork: 3, Reason: 'queue_full' }];
      return this.rowsOf ?? [{ DisplayName: body, Alterable: true, ProducedPerWork: 3 }];
    }
    this.sent.push([command, body]);
    this.paid += 1;
    if (command === 'execute_altering') {
      assert.ok(this.works.length < this.room, 'a paid call to a full queue');
      this.works.push({ DisplayName: body.displayName, FacilityName: METAL, State: 'NotStarted', IsCompleted: false, RemainingSeconds: 300 });
      return { result: 'started' };
    }
    if (command === 'execute_crafting') { this.stock.add(body.displayName, body.craftCount); return { result: 'completed', craftCount: body.craftCount }; }
    throw new Error(command);
  }
}

const STEEL = { type: 'stockpile', item: '강철괴', method: 'alter', quantity: 3000, options: [] };

test('a queue of 4 or of 8: filled to what the game takes, no paid call to a full one', async () => {
  for (const room of [2, 4, 7, 8]) {
    const api = new Game({ 철괴: 900, 석탄: 900 }, { room });
    const stop = new Flag();
    const runner = await start(api, await makePlan(api, [STEEL], RECIPES), 1000, { stop });
    const finished = runner.run();
    for (let i = 0; i < 300 && api.works.length < room; i += 1) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 40));
    stop.set();
    await finished;
    assert.equal(api.sent.length, room);
    assert.equal(runner.plan.limitOf(METAL), room);
  }
});

test('the limit is asked when a queue gets a new length, not every turn; a raised facility is seen', async () => {
  const api = new Game({}, { room: 4 });
  const runner = await start(api, await makePlan(api, [STEEL], RECIPES), 5);
  const works = (n) => Array.from({ length: n }, () => ({ DisplayName: '강철괴', FacilityName: METAL, IsCompleted: false, RemainingSeconds: 300 }));
  api.works = works(4);
  for (let i = 0; i < 5; i += 1) await runner.snapshot();
  assert.equal(api.asked, 1);
  assert.equal(runner.plan.limitOf(METAL), 4);
  api.works = works(3);
  await runner.snapshot();
  assert.equal(api.asked, 1);                    // under a known limit: nothing to ask
  api.room = 5;
  api.works = works(4);
  await runner.snapshot();
  assert.equal(api.asked, 2);
  assert.equal(runner.plan.limitOf(METAL), 5);
});

test('two works of one name: only the first row, the plan\'s own recipe, registers it', async () => {
  const wood = { type: 'stockpile', item: '목재', method: 'alter', quantity: 3, options: [] };
  const normal = { DisplayName: '목재', Alterable: false, ProducedPerWork: 3, Reason: 'not_enough_ingredient', MissingIngredients: [{ DisplayName: '통나무', Required: 10, Owned: 0 }] };
  const bulk = { DisplayName: '목재', Alterable: true, ProducedPerWork: 50 };
  const api = new Game({}, { alterable: [normal, bulk] });
  const runner = await start(api, await makePlan(api, [wood], RECIPES), 50);
  assert.equal(await runner.alterable('목재', false), false);
  assert.equal(await runner.alterable('목재', true), true);
  api.rowsOf = [{ ...normal, Alterable: true, Reason: undefined, MissingIngredients: undefined }, { ...bulk, Alterable: false }];
  assert.equal(await runner.alterable('목재', false), true);

  // the same yield from other materials: the game takes the first row (measured 12-17), the second being ready is nothing
  const top = { type: 'stockpile', item: '최상급 목재', method: 'alter', quantity: 3, options: [] };
  const plan = await makePlan(api, [top], RECIPES);
  assert.deepEqual(plan.recipes['최상급 목재'].inputs, { '상급 목재+': 5, '최상급 통나무': 20, '나무 진액': 16 });
  const lacking = (name, n) => ({ DisplayName: '최상급 목재', Alterable: false, ProducedPerWork: 3, Reason: 'not_enough_ingredient',
    MissingIngredients: [{ DisplayName: name, Required: n, Owned: 0 }] });
  const ready = { DisplayName: '최상급 목재', Alterable: true, ProducedPerWork: 3 };
  const alterable = async (rows, after = false) => { api.rowsOf = rows; return (await start(api, plan, 50)).alterable('최상급 목재', after); };
  assert.equal(await alterable([lacking('상급 목재+', 5), ready]), false);
  assert.equal(await alterable([ready, lacking('단단한 통나무', 4)]), true);
  // the game's first row is not the plan's recipe any more: never registered
  assert.equal(await alterable([lacking('단단한 통나무', 4), ready], true), false);
});

test('a work that shares its name: the materials taken are checked, another recipe\'s end the run after one', async () => {
  const wood = { type: 'stockpile', item: '목재', method: 'alter', quantity: 3000, options: [] };
  const rows = [{ DisplayName: '목재', Alterable: true, ProducedPerWork: 3 }, { DisplayName: '목재', Alterable: true, ProducedPerWork: 50 }];
  class Mill extends Game {
    constructor(takes, alterable) { super({ 통나무: 900 }, { alterable }); this.takes = takes; }
    async call(command, body) {
      const result = await super.call(command, body);
      if (command === 'execute_altering') this.stock.add('통나무', -this.takes);
      return result;
    }
  }
  const run = async (takes, alterable) => {
    const api = new Mill(takes, alterable);
    const stop = new Flag();
    const runner = await start(api, await makePlan(api, [wood], RECIPES), 1000, { stop });
    let end = null;
    const finished = runner.run().catch((error) => { end = error; });
    for (let i = 0; i < 60 && !end; i += 1) await new Promise((r) => setTimeout(r, 5));
    stop.set();
    await finished;
    return [api.sent.length, end];
  };
  let [sent, end] = await run(10, rows);
  assert.ok(sent >= 2 && !end, `${sent} ${end}`);
  [sent, end] = await run(150, rows);                // the 대량 가공 was taken
  assert.equal(sent, 1);
  assert.ok(end instanceof End && /다른 레시피/.test(end.message) && /통나무 150 \(계획 10\)/.test(end.detail), String(end));
  [sent, end] = await run(0, rows);                  // another recipe's materials
  assert.equal(sent, 1);
  assert.ok(end instanceof End);
  [sent, end] = await run(0, rows.slice(0, 1));      // the only work of its name: not checked
  assert.ok(sent >= 2 && !end);
});

test('대량 가공 in the queue counts as what it makes', async () => {
  const plan = await makePlan(new Game({}), [STEEL, { type: 'stockpile', item: '철괴', method: 'alter', quantity: 90, options: [] },
    { type: 'stockpile', item: '목재', method: 'alter', quantity: 90, options: [] }], RECIPES);
  const work = (DisplayName, FacilityName, RemainingSeconds) => ({ DisplayName, FacilityName, RemainingSeconds, IsCompleted: false });
  assert.deepEqual(Object.fromEntries(plan.counts([work('철괴', METAL, 450), work('철괴(철 광석)', METAL, 30), work('목재', WOOD, 675), work('목재', WOOD, 45)])),
    Object.fromEntries(new Counter({ 철괴: 53, 목재: 53 })));
});

test('the catalog: 대량 철괴 is the last recipe and never the default, saved recipe numbers stay', () => {
  const ix = goalTree.index(catalog, { 철괴: '철괴(철 광석)' });
  assert.deepEqual(goalTree.recipesOf(ix, '철괴', 'alter').map((r) => r.label), ['철괴(철 광석)', '철괴(광석)', '철괴']);
  assert.equal(goalTree.index(catalog).works.get('철괴') === '철괴', false);
  // a name with two works keeps the normal yield; the bulk one is only known by its name
  for (const [work, per] of Object.entries(catalog.bulk)) assert.ok(catalog.alter[work][1] * 5 < per, work);
  // works that share a name: the game's first row (execute_altering knows no other)
  for (const [work, first] of [['은합금괴', '특수강괴'], ['최상급 목재', '상급 목재+'], ['최상급 옷감', '상급 옷감+'], ['최상급 가죽', '상급 가죽+']]) {
    assert.equal(catalog.alter[work][4][first], 5, work);
  }
  // amounts of 64 and more (read wrong until 12-17)
  assert.deepEqual(catalog.alter['식물 섬유'][4], { '긴 줄기': 150 });
  assert.equal(catalog.alter['두꺼운 옷감'][4]['상급 양털'], 100);
  assert.equal(catalog.alter['튼튼한 밧줄'][4]['식물 섬유'], 90);
});

test('several recipes of a name: the chosen one\'s variant is sent; a hidden one is not replaced by another', async () => {
  const name = Object.keys(catalog.craft).find((n) => catalog.craft[n].length === 2);
  const rows = catalog.craft[name].map(([per, inputs], i) => ({ DisplayName: name, Variant: i + 1, Craftable: i === 1, ProducedPerCraft: per,
    Ingredients: Object.entries(inputs).map(([DisplayName, Required]) => ({ DisplayName, Required, Owned: 0 })) }));
  const goal = (recipe) => ({ type: 'count', item: name, method: 'craft', quantity: 1, options: [], recipe });
  const api = new Game(Object.fromEntries(catalog.craft[name].flatMap(([, inputs]) => Object.keys(inputs)).map((n) => [n, 9999])), { craftable: rows });
  const runner = await start(api, await makePlan(api, [goal(1)], RECIPES), 50);
  assert.equal(await runner.run(), '목표를 달성했습니다.');
  assert.deepEqual(api.sent, [['execute_crafting', { displayName: name, variant: 2, craftCount: 1 }]]);
  // the first recipe is not craftable: the other one's Craftable does not count for it
  assert.equal(await (await start(api, await makePlan(api, [goal(0)], RECIPES), 50)).available('get_craftable_items', 'Craftable', name), false);
  // the game shows only the first one now (no Variant then)
  api.craftable = [{ ...rows[0], Variant: undefined }];
  await assert.rejects(makePlan(api, [goal(1)], RECIPES), (e) => e instanceof End && /제작 레시피를 확인할 수 없습니다/.test(e.message));
  assert.equal((await makePlan(api, [goal(0)], RECIPES)).recipes[name].variant, undefined);
});

test('a gather whose bottles ran out on the way: what it gathered counts, the run goes on', async () => {
  const water = { type: 'stockpile', item: '물이 든 병', method: 'gather', quantity: 40, options: [] };
  class Well extends Game {
    async call(command, body) {
      if (command !== 'execute_gathering') return super.call(command, body);
      this.sent.push(command);
      this.paid += 1;
      if (this.sent.length > 2) return { error: 'required_consumable_missing', message: 'x', gained: 0, target: 100 };
      this.stock.add('물이 든 병', 15);
      return { error: 'required_consumable_missing', message: 'x', gained: 15, target: 100 };
    }
  }
  const api = new Well({});
  const runner = await start(api, await makePlan(api, [water], RECIPES), 50);
  await assert.rejects(runner.run(), (e) => e instanceof End);      // none gathered: the refusal ends it, as before
  assert.equal(api.stock.get('물이 든 병'), 30);
  assert.equal(api.sent.length, 3);
});
