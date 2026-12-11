// 아이템 양산 (user 12-10) and the list's order (user 12-10): the model's saved form (an older version still reads it),
// the most counts the stock makes, a run of 양산 goals on a fake connector (no game - paid calls only reach the fake),
// and who gets a short material when two goals want it. Made-up items and stock.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const model = require('../src/scenario-model');
const { Plan, Counter } = require('../src/runner/stockpile');
const { Flag, runScenario, estimateMass } = require('../src/runner/runner');
const { MMError, GameError } = require('../src/runner/connector');

const WING = '정령의 날개';
const craft = (inputs, per = 1) => ({ kind: 'craft', per_work: per, inputs });
const mass = (item, options = [], extra = {}) => ({ type: 'mass', item, method: 'craft', options, ...extra });

// crafts only: recipes { name: inputs }; extra: name -> output added on that name's first craft (a great success)
class Crafts {
  constructor(recipes, stock, { extra = {}, refuse = [] } = {}) {
    Object.assign(this, { WING, MMError, GameError, recipes, extra, refuse });
    this.stock = new Counter(stock);
    this.paid = 0;
    this.crafts = [];
    this.events = [];
  }
  async who() { return '1000|test'; }
  payloadList(data) { return Array.isArray(data) ? data : null; }
  async call(command, body = null) {
    if (command === 'get_activity') return {};
    if (command === 'get_currencies') return [{ DisplayName: WING, Amount: 1000 - this.paid * 5 }];
    if (command === 'get_items') return [...this.stock].filter(([, n]) => n > 0).map(([name, count]) => ({ DisplayName: name, Count: count, Location: 'account_storage' }));
    if (command === 'get_altering_works') return [];
    if (command === 'get_inventory') return { CurrentInventoryWeight: 10, MaxInventoryWeight: 100 };
    if (command === 'get_craftable_items') {
      const inputs = this.recipes[body];
      return inputs ? [{ DisplayName: body, Craftable: true, ProducedPerCraft: 1,
        Ingredients: Object.entries(inputs).map(([DisplayName, Required]) => ({ DisplayName, Required })) }] : [];
    }
    if (command === 'execute_crafting') {
      this.paid += 1;
      const { displayName: name, craftCount: count } = body;
      if (this.refuse.length) return { error: this.refuse.shift() };
      for (const [m, n] of Object.entries(this.recipes[name])) {
        if (this.stock.get(m) < n * count) throw new Error(`${name} x${count}: ${m} short`);
        this.stock.add(m, -n * count);
      }
      this.stock.add(name, count + (this.extra[name] ?? 0));
      delete this.extra[name];
      this.crafts.push([name, count]);
      return { result: 'completed', craftCount: count };
    }
    throw new Error(`unexpected ${command}`);
  }
}

async function run(api, goals, o = {}) {
  const events = [];
  const result = await runScenario({ api, request: { goals, budget: 1000 }, recipes: {}, stop: new Flag(), resume: o.resume ?? new Flag(),
    emit: (state, text, data = {}) => { events.push({ state, text, ...data }); o.emit?.(state, text, data); }, poll: 1 });
  return { ...result, events };
}

test('model: a 양산 goal has no quantity, no gathering, sits at the end; done goes on', () => {
  const state = model.validate({ selected: 'a', entries: [{ id: 'a', name: 'x', goals: [
    { type: 'mass', item: '강철괴', method: 'alter', options: ['g:석탄', 'a:철괴'], done: 3 },
    { type: 'count', item: '강철괴', method: 'alter', quantity: 5, options: [] },
    { type: 'mass', item: '목재', method: 'alter', options: [], enabled: false },
  ] }] });
  assert.deepEqual(state.entries[0].goals.map((g) => g.type), ['count', 'mass', 'mass']);
  assert.deepEqual(state.entries[0].goals[1], { type: 'mass', item: '강철괴', method: 'alter', options: ['a:철괴'], done: 3 });
  assert.equal(state.entries[0].goals[2].enabled, false);
  assert.equal(model.label(state.entries[0].goals[1]), '강철괴 양산');
  assert.deepEqual(model.labelParts({ type: 'stockpile', item: '목재', quantity: 1200, options: [] }), ['목재', '1,200개 비축']);
  assert.throws(() => model.goal({ type: 'mass', item: '석탄', method: 'gather', options: [] }));
});

test('model: the saved form reads back the same, and as an older version reads it - a disabled 1-count goal', () => {
  const state = model.validate({ selected: 'a', entries: [{ id: 'a', name: 'x', goals: [
    mass('크레센트 엣지소드S', [], { done: 4 }), { ...mass('강철괴'), method: 'alter', enabled: false }] }] });
  const saved = JSON.parse(JSON.stringify(model.stored(state)));
  assert.deepEqual(model.validate(saved), state);
  // 1.9.0 knows stockpile and count only: each 양산 line must be a count goal it accepts, unchecked so it never runs
  for (const goal of saved.entries[0].goals) {
    assert.equal(goal.type, 'count');
    assert.equal(goal.enabled, false);
    assert.equal(goal.quantity, 1);
  }
  // and what that version saves back (the extra fields dropped) is still a list, not an error
  const dropped = { ...saved, entries: saved.entries.map((e) => ({ ...e, goals: e.goals.map(({ mass: _, massDone: __, massOff: ___, ...g }) => g) })) };
  assert.deepEqual(model.validate(dropped).entries[0].goals.map((g) => g.type), ['count', 'count']);
});

test('capacity: the most counts with nothing short, and what runs out first', () => {
  const R = { 엣지: craft({ 강철: 2, 가죽: 1 }), 강철: craft({ 철: 3 }) };
  const plan = new Plan([mass('엣지', ['c:강철'])], R);
  // 강철 held 1, 철 12 makes 4 more -> 5 강철 -> 2 엣지; 가죽 would allow 9
  const stock = new Counter({ 강철: 1, 철: 12, 가죽: 9 });
  assert.deepEqual(plan.remeasure(stock, new Counter(stock), []), { count: 2, short: '철' });
  // the sub craft unchecked: only the 강철 held
  const held = new Plan([mass('엣지')], R);
  assert.deepEqual(held.remeasure(stock, new Counter(stock), []), { count: 0, short: '강철' });
  // a shared material: 철 also in the final recipe
  const shared = new Plan([mass('엣지', ['c:강철'])], { 엣지: craft({ 강철: 1, 철: 1 }), 강철: craft({ 철: 2 }) });
  const s2 = new Counter({ 철: 30 });
  assert.equal(shared.remeasure(s2, new Counter(s2), []).count, 10);
  // the calls: the 강철 step and the 엣지 step, one each
  assert.deepEqual(plan.effort(stock, new Counter(stock), []), { calls: 2, seconds: 0 });
});

test('a 양산 run makes as many as the stock allows, measuring again after each call (a great success adds one)', async () => {
  const api = new Crafts({ 엣지: { 강철: 1 }, 강철: { 철: 2 } }, { 철: 6 }, { extra: { 강철: 1 } });
  const result = await run(api, [mass('엣지', ['c:강철'])]);
  assert.equal(result.text, '목표를 달성했습니다.');
  assert.deepEqual(api.crafts, [['강철', 3], ['엣지', 4]]);
  assert.equal(api.stock.get('철'), 0);
  const counts = result.events.filter((e) => e.state === 'count').flatMap((e) => e.counts);
  assert.deepEqual(counts.at(-1), { item: '엣지', method: 'craft', done: 4, mass: true });
  const tip = result.events.filter((e) => e.path).map((e) => e.path[0]);
  assert.ok(tip.includes('엣지 (0/약 3회) 양산'), tip.join(' | '));
});

test('two 양산 goals: the upper one first, the next from what it left; a stockpile target before them stays', async () => {
  const api = new Crafts({ 엣지: { 강철: 2 }, 방패: { 강철: 1 }, 강철: { 철: 1 } }, { 강철: 10 });
  const result = await run(api, [{ type: 'stockpile', item: '강철', method: 'craft', quantity: 3, options: [] },
    mass('엣지'), mass('방패')]);
  assert.equal(result.text, '비축 목표를 달성했습니다.');
  assert.deepEqual(api.crafts, [['엣지', 3], ['방패', 1]]);
  assert.equal(api.stock.get('강철'), 3);
});

test('the other goals stopped short: the 양산 goal still runs around what they keep, and the end says why', async () => {
  // 방패 x2 needs 강철 2 and 가죽 2 (none, nothing gathers it): it stops; its 강철 is kept from the 양산 goal
  const api = new Crafts({ 엣지: { 강철: 1 }, 방패: { 강철: 1, 가죽: 1 } }, { 강철: 5 });
  const result = await run(api, [{ type: 'count', item: '방패', method: 'craft', quantity: 2, options: [] }, mass('엣지')]);
  assert.deepEqual(api.crafts, [['엣지', 3]]);
  assert.equal(result.outcome, 'problem');
  assert.ok(result.events.some((e) => e.state === 'manual' && e.text === result.text), result.text);
});

test('a bag short of 분해된 장비 부품: a red pause that says so, then it goes on', async () => {
  const api = new Crafts({ 엣지: { 강철: 1 } }, { 강철: 2 }, { refuse: ['insufficient_transfer_cost'] });
  const resume = new Flag();
  const result = await run(api, [mass('엣지')], { resume, emit: (state, text, data) => { if (data.kind === 'retry') resume.set(); } });
  const pause = result.events.find((e) => e.kind === 'retry');
  assert.equal(pause.text, '엣지 · 분해된 장비 부품이 모자라 창고 재료를 쓸 수 없습니다 · 가방에 채우면 다시 진행합니다.');
  assert.equal(pause.manual, true);
  assert.equal(result.text, '목표를 달성했습니다.');
  assert.deepEqual(api.crafts, [['엣지', 2]]);
});

test('estimate: free reads only; a second 양산 goal counts from what the first leaves', async () => {
  const api = new Crafts({ 엣지: { 강철: 2 }, 방패: { 강철: 1 } }, { 강철: 7 });
  assert.deepEqual(await estimateMass(api, {}, mass('엣지')), { count: 3, short: '강철', wings: 5, hours: 0, before: false });
  const second = await estimateMass(api, {}, mass('방패'), [mass('엣지')]);
  assert.equal(second.count, 1);
  assert.equal(second.before, true);
  assert.equal(api.paid, 0);
});

test('the list order: a short material goes to the goal above; one held back for it says so', async () => {
  const R = { 갑: craft({ 철: 5 }), 을: craft({ 철: 5 }) };
  const stock = new Counter({ 철: 5 });
  const next = (goals, s = stock) => new Plan(goals, R).next(s, new Counter(s), [], async () => false, async () => false, false, async () => true);
  const 갑 = { type: 'count', item: '갑', method: 'craft', quantity: 1, options: [] };
  const 을 = { type: 'count', item: '을', method: 'craft', quantity: 1, options: [] };
  assert.equal((await next([을, 갑])).name, '을');
  assert.equal((await next([갑, 을])).name, '갑');
  // 갑 cannot be made (its 가죽 is missing) but keeps its 철: 을 waits, and the plan says why
  const R2 = { 갑: craft({ 철: 5, 가죽: 1 }), 을: craft({ 철: 5 }) };
  const plan = new Plan([갑, 을], R2);
  const action = await plan.next(stock, new Counter(stock), [], async () => false, async () => false, false, async () => true);
  assert.equal(action.kind, 'stalled');
  assert.equal(plan.heldBack, '을');
});

// 12-11 (설치본 1.10.0, '주간 스크롤 납품'): 양산 목재+ then 양산 강철괴 - the 목재 facility full of 목재+ works kept the
// 강철괴 goal from ever starting. All goals run together now: each facility on its own, materials in list order.
const RECIPE = { ...require('../src/runner/stockpile').ALTER_RECIPES, ...require('../src/runner/recipes.json') };
const WOOD = '목재 가공 시설';
const METAL = '금속 가공 시설';
const works = (display, facility, completed, count) =>
  Array.from({ length: count }, () => ({ DisplayName: display, FacilityName: facility, IsCompleted: completed }));
const alterMass = (item, options) => ({ type: 'mass', item, method: 'alter', options });
const twoMasses = () => new Plan([alterMass('목재+', ['a:목재']), alterMass('강철괴', ['a:철괴'])], RECIPE);
const choose = async (plan, stock, queue) => {
  const usable = new Counter(stock);
  plan.remeasure(stock, usable, queue);
  return plan.next(stock, usable, queue, async () => true, async () => false, false, async () => true);
};

test('two 양산 goals on different facilities: the first one full, the second goes on', async () => {
  const stock = new Counter({ 통나무: 900, '나무 진액': 400, 목재: 30, '철 광석': 4696, 석탄: 1722, 철괴: 25 });
  const queue = [...works('목재+', WOOD, false, 1), ...works('목재+', WOOD, false, 6)];
  const action = await choose(twoMasses(), stock, queue);
  assert.deepEqual([action.kind, action.name], ['alter', '강철괴']);
});

test('a full facility of finished works (an earlier run too) is collected first, even with nothing to register there', async () => {
  const stock = new Counter({ 통나무: 900, '나무 진액': 400, 목재: 30, '철 광석': 4696, 석탄: 1722, 철괴: 2 });
  const queue = [...works('목재+', WOOD, false, 7), ...works('강철괴', METAL, true, 1), ...works('철괴(철 광석)', METAL, true, 6)];
  const action = await choose(twoMasses(), stock, queue);
  assert.deepEqual([action.kind, action.name], ['collect', '강철괴']);
  // a facility the scenario does not use is left alone (a 약품 work the user started)
  const other = [...works('목재+', WOOD, false, 7), ...works('튼튼 버섯 진액', '약품 가공 시설', true, 7)];
  const elsewhere = await choose(twoMasses(), stock, other);
  assert.notEqual(elsewhere.kind, 'collect');
});

test('the 양산 count reads finished works not yet collected as stock on the way', () => {
  const plan = new Plan([alterMass('강철괴', ['a:철괴'])], RECIPE);
  const stock = new Counter({ 철괴: 2, 석탄: 100 });
  // 철괴 2 + six finished 철괴 works (x3) = 20 -> 6 강철괴 works
  assert.equal(plan.remeasure(stock, new Counter(stock), works('철괴(철 광석)', METAL, true, 6)).count, 6);
});

test('one facility, two goals: the work of the goal higher in the list first', async () => {
  // made-up works at one facility, nothing shared: the upper goal's first, the longer work no longer goes ahead of it
  const R = { 짧은: { per_work: 1, inputs: { 갑: 1 }, seconds: 30, facility: '시설' }, 긴: { per_work: 1, inputs: { 을: 1 }, seconds: 3000, facility: '시설' } };
  const stock = new Counter({ 갑: 5, 을: 5 });
  assert.equal((await choose(new Plan([alterMass('짧은', []), alterMass('긴', [])], R), stock, [])).name, '짧은');
  assert.equal((await choose(new Plan([alterMass('긴', []), alterMass('짧은', [])], R), stock, [])).name, '긴');
});

// 가공 on a fake connector: works stay as set up (the 목재 facility never finishes here); a 금속 registration stops the run
class Alters {
  constructor(stock, queue, stop) {
    Object.assign(this, { WING, MMError, GameError, stop });
    this.stock = new Counter(stock);
    this.works = queue;
    this.paid = 0;
    this.commands = [];
  }
  async who() { return '1000|test'; }
  payloadList(data) { return Array.isArray(data) ? data : null; }
  facilityOf(work) { return Object.values(RECIPE).find((r) => (r.work ?? null) === work)?.facility ?? RECIPE[work]?.facility; }
  async call(command, body = null) {
    if (command === 'get_activity') return {};
    if (command === 'get_currencies') return [{ DisplayName: WING, Amount: 1000 - this.paid * 5 }];
    if (command === 'get_items') return [...this.stock].filter(([, n]) => n > 0).map(([name, count]) => ({ DisplayName: name, Count: count, Location: 'account_storage' }));
    if (command === 'get_altering_works') return this.works;
    if (command === 'get_inventory') return { CurrentInventoryWeight: 10, MaxInventoryWeight: 100 };
    if (['get_gatherable_items', 'get_craftable_items'].includes(command)) return [];
    if (command === 'get_alterable_items') {
      const full = this.works.filter((w) => w.FacilityName === this.facilityOf(body)).length >= 7;
      return [{ DisplayName: body, Alterable: !full, ...(full && { Reason: 'queue_full' }) }];
    }
    this.commands.push([command, body.displayName]);
    if (command === 'complete_altering_work') {
      const at = this.works.findIndex((w) => w.DisplayName === body.displayName && w.IsCompleted);
      this.works = this.works.filter((_, i) => i !== at);
      const name = Object.keys(RECIPE).find((n) => (RECIPE[n].work ?? n) === body.displayName);
      this.stock.add(name, RECIPE[name].per_work);
      return { rewards: [] };
    }
    if (command === 'execute_altering') {
      this.paid += 1;
      const facility = this.facilityOf(body.displayName);
      this.works = [...this.works, { DisplayName: body.displayName, FacilityName: facility, IsCompleted: false }];
      const name = Object.keys(RECIPE).find((n) => (RECIPE[n].work ?? n) === body.displayName);
      for (const [m, n] of Object.entries(RECIPE[name].inputs)) this.stock.add(m, -n);
      if (facility === METAL) this.stop.set();
      return { result: 'started' };
    }
    throw new Error(`unexpected ${command}`);
  }
}

test('a run (12-11 case): 양산 목재+ with its facility full, 양산 강철괴 below - the 금속 works are collected and 강철괴 goes on', async () => {
  const stop = new Flag();
  const queue = [...works('목재+', WOOD, false, 7), ...works('강철괴', METAL, true, 1), ...works('철괴(철 광석)', METAL, true, 6)];
  const api = new Alters({ 통나무: 900, '나무 진액': 400, 목재: 30, '철 광석': 4696, 석탄: 1722, 철괴: 2, 강철괴: 724 }, queue, stop);
  const result = await runScenario({ api, request: { goals: [alterMass('목재+', ['a:목재']), alterMass('강철괴', ['a:철괴'])], budget: 1000 },
    recipes: RECIPE, stop, resume: new Flag(), emit: () => {}, poll: 1 });
  assert.equal(result.outcome, 'stopped');
  const collected = api.commands.filter(([c]) => c === 'complete_altering_work').map(([, n]) => n);
  assert.ok(collected.length >= 1, 'the full 금속 facility is collected first');
  assert.equal(api.commands[0][0], 'complete_altering_work');
  const [command, work] = api.commands.at(-1);
  assert.equal(command, 'execute_altering');
  assert.ok(['강철괴', '철괴(철 광석)'].includes(work), work);
  assert.ok(!api.commands.some(([c, n]) => c === 'execute_altering' && n === '목재+'), 'its facility is full');
});
