// src/runner/runner.js + worker.js - the running cases of the first runner's test_stockpile.py, one for one, on a fake
// connector (no game, no CLI - paid calls only ever reach the fake). Made-up stock.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createInterface } = require('node:readline');
const { Plan, Counter, ALTER_RECIPES } = require('../src/runner/stockpile');
const { Runner, End, Flag, makePlan, validateBudget } = require('../src/runner/runner');
const { spawnWorker } = require('../src/runner/worker');
const { MMError, GameError, payloadList } = require('../src/runner/connector');
const RECIPES = require('../src/runner/recipes.json');

const METAL = '금속 가공 시설';
const TEXTILE = '옷감 가공 시설';
const STEEL = { item: 'steel', quantity: 90, options: ['iron', 'iron-ore', 'coal'] };
const CLOTH = { item: 'cloth', quantity: 72, options: ['cloth', 'cloth-wool', 'wool'] };
const KIT_NAME = '전문 캠프파이어 키트';
const KIT = { item: 'campfire-kit', quantity: 4, options: ['branch', 'log-plus', 'stone'] };
const KIT_INPUTS = { 나뭇가지: 5, '상급 통나무+': 4, 돌멩이: 10 };
const KIT_RECIPE = { kind: 'craft', per_work: 1, inputs: KIT_INPUTS };
const LEATHER = { item: 'leather-plus', quantity: 3, options: ['tannin', 'leather', 'hide'] };
const WING = '정령의 날개';
const queue = (facility, display, completed, count = 7) =>
  Array.from({ length: count }, () => ({ DisplayName: display, FacilityName: facility, IsCompleted: completed }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = () => {};

class FakeConnector {
  constructor() {
    this.WING = WING;
    this.MMError = MMError;
    this.GameError = GameError;
    this.stock = new Counter({ 강철괴: 183, 철괴: 3, 석탄: 4 });
    this.paid = 0;
    this.works = [];
    this.commands = [];
    this.bag = 10;               // the bag in % of 100
  }
  async who() { return '1000|test'; }
  payloadList(data) { return Array.isArray(data) ? data : null; }
  async call(command, body = null) {
    if (command === 'get_activity') return {};
    if (command === 'get_currencies') return [{ DisplayName: WING, Amount: 50 - this.paid * 5 }];
    if (command === 'get_items') return [...this.stock].map(([name, count]) => ({ DisplayName: name, Count: count, Location: 'account_storage' }));
    if (command === 'get_altering_works') return this.works;
    if (command === 'get_inventory') return { CurrentInventoryWeight: this.bag, MaxInventoryWeight: 100 };
    if (command === 'get_alterable_items') return [{ DisplayName: body, Alterable: true }];
    this.commands.push(command);
    if (command === 'execute_altering') {
      this.paid += 1;
      this.works = queue(METAL, body.displayName, true, 1);
      this.stock.subtract(RECIPES[body.displayName].inputs);
      return { result: 'started' };
    }
    if (command === 'complete_altering_work') {
      this.works = [];
      this.stock.add(body.displayName, 3);
      return { rewards: [] };
    }
    throw new Error(`unexpected ${command}`);
  }
}

const start = (api, plan, budget, o = {}) =>
  Runner.start(api, plan, budget, o.stop ?? new Flag(), o.resume ?? new Flag(), o.emit ?? quiet,
    { poll: o.poll ?? 5, retryCharged: o.retryCharged ?? [1, 2, 3], retryFree: o.retryFree ?? 1, weightPoll: o.weightPoll ?? 1, recheck: o.recheck ?? 1 });

test('graceful stop leaves the current gather running and starts no new work', async () => {
  const started = new Flag();
  const release = new Flag();
  class Gathering extends FakeConnector {
    async call(command, body) {
      if (command === 'get_gatherable_items') return [{ DisplayName: body, ToolOk: true }];
      if (command === 'execute_gathering') {
        this.commands.push(command);
        this.paid += 1;
        started.set();
        if (!await release.wait(2000)) throw new Error('test did not complete gathering');
        return { result: 'completed', gained: 100 };
      }
      return super.call(command, body);
    }
  }
  const api = new Gathering();
  api.stock.clear();
  const stop = new Flag();
  const runner = await start(api, new Plan([STEEL], RECIPES), 10, { stop });
  const finished = runner.run();
  let done = false;
  finished.then(() => { done = true; });
  assert.ok(await started.wait(1000));
  stop.set();
  await sleep(30);
  assert.equal(done, false);
  assert.equal(await runner.interrupt(), null);
  assert.deepEqual(api.commands, ['execute_gathering']);
  release.set();
  assert.equal(await finished, '시나리오를 중지했습니다.');
  assert.deepEqual(api.commands, ['execute_gathering']);
  assert.equal(api.paid, 1);
});

test('force stop interrupts a blocking craft via the connector', async () => {
  const started = new Flag();
  const interrupted = new Flag();
  class Crafting extends FakeConnector {
    async call(command, body) {
      if (command === 'get_craftable_items') return [{ DisplayName: body, Craftable: true }];
      if (command === 'get_inventory') return { CurrentInventoryWeight: 5, MaxInventoryWeight: 100 };
      if (command === 'execute_crafting') {
        this.commands.push(command);
        this.paid += 1;
        started.set();
        if (!await interrupted.wait(2000)) throw new Error('craft was not interrupted');
        return { error: 'canceled' };
      }
      if (command === 'stop_action') { this.commands.push(command); interrupted.set(); return { message: 'Stopped' }; }
      return super.call(command, body);
    }
  }
  const api = new Crafting();
  for (const [n, q] of Object.entries(KIT_INPUTS)) api.stock.add(n, q * 4);
  const runner = await start(api, new Plan([KIT], { ...RECIPES, [KIT_NAME]: KIT_RECIPE }), 10);
  const finished = runner.run();
  assert.ok(await started.wait(1000));
  runner.stop.set();
  await runner.forceStop();
  assert.equal(await finished, '시나리오를 중지했습니다.');
  assert.deepEqual(api.commands, ['execute_crafting', 'stop_action']);
  assert.equal(api.paid, 1);
});

test('manual tannin notice; resumes when real powder appears', async () => {
  class Leather extends FakeConnector {
    async call(command, body) {
      if (command === 'execute_altering') {
        const name = body.displayName;
        this.paid += 1;
        this.commands.push(name);
        this.works = queue('가죽 가공 시설', name, true, 1);
        this.stock.subtract(ALTER_RECIPES[name].inputs);
        return { result: 'started' };
      }
      return super.call(command, body);
    }
  }
  const api = new Leather();
  api.stock.update({ 가죽: 3, 나뭇가지: 3 });
  const messages = [];
  const emit = (state, text) => { if (state === 'manual') { messages.push(text); api.stock.set('타닌 가루', 4); } };
  const runner = await start(api, new Plan([LEATHER], RECIPES), 5, { emit, poll: 0 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.deepEqual(messages, ['타닌 가루가 4개 부족합니다. 나뭇가지를 직접 분해해 주세요.']);
  assert.deepEqual(api.commands, ['가죽+', 'complete_altering_work']);
});

test('fast gathering checks the waypoint gain and 콜헨 before chopping', async () => {
  class Lumber extends FakeConnector {
    constructor() { super(); this.town = '콜헨'; }
    async call(command, body) {
      if (command === 'get_gatherable_items') return [{ DisplayName: body, ToolOk: true }];
      if (command === 'get_current_environment') return { GameSpaceDisplayName: this.town };
      if (command === 'execute_gathering') {
        const name = body.displayName;
        this.commands.push(name);
        this.stock.add(name, 1);
        this.paid += 1;
        return { result: 'completed', gained: 1 };
      }
      return super.call(command, body);
    }
  }
  const api = new Lumber();
  api.stock.update({ '상급 통나무+': 16, 돌멩이: 40 });
  const plan = new Plan([{ ...KIT, gatherModes: { branch: 'fast' } }], { ...RECIPES, [KIT_NAME]: KIT_RECIPE });
  const runner = await start(api, plan, 15);
  let waypoint = await runner.choose();
  assert.equal(waypoint.route, 'via');
  assert.equal(runner.gatherDone(waypoint, await runner.snapshot()), false);
  api.town = '던바튼';
  await assert.rejects(runner.gather(waypoint), (e) => e instanceof End && /콜헨 도착/.test(e.message));
  api.town = '콜헨';
  waypoint = await runner.choose();
  await runner.gather(waypoint);
  assert.equal(runner.gatherDone(waypoint, await runner.snapshot()), true);
  const log = await runner.choose();
  assert.equal(log.name, '통나무');
  assert.equal(runner.gatherDone(log, await runner.snapshot()), false);
  await runner.gather(log);
  api.stock.set('나뭇가지', 20);
  assert.equal(runner.gatherDone(log, await runner.snapshot()), true);
  assert.deepEqual(api.commands, ['상급 통나무+', '상급 통나무+', '통나무']);
});

test('craft uses the live recipe and chunks only when the facility requires it', async () => {
  class Craft extends FakeConnector {
    async call(command, body) {
      if (command === 'get_craftable_items') {
        return [{ DisplayName: KIT_NAME, Craftable: true, ProducedPerCraft: 1,
          Ingredients: Object.entries(KIT_INPUTS).map(([n, q]) => ({ DisplayName: n, Required: q, Owned: 0 })) }];
      }
      if (command === 'get_inventory') return { CurrentInventoryWeight: 50, MaxInventoryWeight: 1000 };
      if (command === 'execute_crafting') {
        const count = body.craftCount;
        this.commands.push([body.displayName, count]);
        if (count > 2) return { error: 'invalid_count', maxCount: 2 };
        this.paid += 1;
        for (const [n, q] of Object.entries(KIT_INPUTS)) this.stock.add(n, -q * count);
        this.stock.add(KIT_NAME, count);
        return { result: 'completed', craftCount: count };
      }
      return super.call(command, body);
    }
  }
  const api = new Craft();
  for (const [n, q] of Object.entries(KIT_INPUTS)) api.stock.add(n, q * 4);
  const plan = await makePlan(api, [KIT], RECIPES);
  const runner = await start(api, plan, 10);
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.deepEqual(api.commands, [[KIT_NAME, 4], [KIT_NAME, 2], [KIT_NAME, 2]]);
  assert.equal(api.paid, 2);
});

// user 12-05: a craft call blocks while each craft's output lands at once - free reads in the meantime tell the tooltip
// (made/amount), past the amount on an extra, and no paid call is added
test('a craft in flight counts what it has made so far in the tooltip', async () => {
  const release = new Flag();
  class Slow extends FakeConnector {
    async call(command, body) {
      if (command === 'get_craftable_items') return [{ DisplayName: KIT_NAME, Craftable: true, ProducedPerCraft: 1,
        Ingredients: Object.entries(KIT_INPUTS).map(([n, q]) => ({ DisplayName: n, Required: q, Owned: 0 })) }];
      if (command === 'get_inventory') return { CurrentInventoryWeight: 50, MaxInventoryWeight: 1000 };
      if (command === 'execute_crafting') {
        this.commands.push(command);
        this.paid += 1;
        for (let i = 0; i < body.craftCount; i += 1) {      // one at a time, as the game
          for (const [n, q] of Object.entries(KIT_INPUTS)) this.stock.add(n, -q);
          this.stock.add(KIT_NAME, 1);
          await sleep(15);
        }
        this.stock.add(KIT_NAME, 1);                        // a great success's extra
        await release.wait(2000);
        return { result: 'completed', craftCount: body.craftCount };
      }
      return super.call(command, body);
    }
  }
  const api = new Slow();
  for (const [n, q] of Object.entries(KIT_INPUTS)) api.stock.add(n, q * 4);
  api.stock.add(KIT_NAME, 2);
  const paths = [];
  const emit = (state, text, data) => { if (data?.path) paths.push(data.path.at(-1)); };
  const runner = await start(api, await makePlan(api, [{ ...KIT, quantity: 6 }], RECIPES), 5, { emit, poll: 10 });
  const run = runner.run();
  try {
    const deadline = Date.now() + 10000;
    while (!paths.includes(`${KIT_NAME} (5/4개) 제작 중`) && Date.now() < deadline) await sleep(5);
    assert.ok(paths.includes(`${KIT_NAME} (5/4개) 제작 중`), paths.join(' / '));
  } finally {
    release.set();
  }
  assert.equal(await run, '비축 목표를 달성했습니다.');
  const counted = paths.filter((p) => p.includes('/4개) 제작 중')).map((p) => Number(p.match(/\((\d+)\//)[1]));
  assert.equal(counted[0], 0);
  assert.ok(counted.every((v, i) => !i || v >= counted[i - 1]), `goes up only: ${counted}`);
  assert.deepEqual(api.commands, ['execute_crafting']);
  assert.equal(api.paid, 1);
});

test('the budget refuses more than 10,000 wings (and anything not a multiple of 5)', () => {
  assert.equal(validateBudget(10000), 10000);
  for (const bad of [10005, 7, -5, 1.5, '1000', null]) assert.throws(() => validateBudget(bad), /날개 한도/);
});

test('a small target registers once, then collects without more wings', async () => {
  const api = new FakeConnector();
  const progress = [];
  const emit = (state, text, data) => { if (state === 'progress') progress.push(data.percent); };
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5, { emit });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.deepEqual(api.commands, ['execute_altering', 'complete_altering_work']);
  assert.deepEqual(progress, [98, 100]);
  assert.equal(runner.initialWings, 50);
  assert.equal(await runner.wings(), 45);
});

test('a zero budget sends no paid call', async () => {
  const api = new FakeConnector();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 0);
  await assert.rejects(runner.run(), /날개 한도/);
  assert.deepEqual(api.commands, []);
});

test('the budget counts attempts: 10 wings = two paid calls, never a third', async () => {
  class Endless extends FakeConnector {
    async call(command, body) {
      if (command === 'execute_altering') {
        this.commands.push(command);
        this.paid += 1;
        this.works = [];                 // never shows up: the plan keeps asking
        return { result: 'started' };
      }
      return super.call(command, body);
    }
  }
  const api = new Endless();
  api.stock = new Counter({ 철괴: 30, 석탄: 40 });
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 900 }], RECIPES), 10);
  await assert.rejects(runner.run(), /날개 한도/);
  assert.deepEqual(api.commands, ['execute_altering', 'execute_altering']);
});

test('a live gather is interrupted only after a facility can be serviced', async () => {
  const doneGathering = new Flag();
  const stop = new Flag();
  class Queue extends FakeConnector {
    constructor() { super(); this.readingDuringGather = 0; this.gathering = false; }
    async call(command, body) {
      if (command === 'get_alterable_items') return [{ DisplayName: body, Alterable: false, Reason: 'queue_full' }];
      if (command === 'get_gatherable_items') return [{ DisplayName: body, ToolOk: true }];
      if (command === 'get_altering_works') {
        this.readingDuringGather += Number(this.gathering);
        return [...queue(METAL, '강철괴', false), ...queue(TEXTILE, '옷감+', this.readingDuringGather >= 3)];
      }
      if (command === 'execute_gathering') {
        this.commands.push(command);
        this.gathering = true;
        this.paid += 1;
        if (!await doneGathering.wait(2000)) throw new Error('gathering was not interrupted');
        throw new MMError('execute_gathering -> exit 3 (canceled)');
      }
      if (command === 'stop_action') { this.commands.push(command); doneGathering.set(); return { message: 'Stopped' }; }
      if (command === 'complete_altering_work') { this.commands.push([command, body.displayName]); stop.set(); return { rewards: [] }; }
      return super.call(command, body);
    }
  }
  const api = new Queue();
  api.stock.update({ 옷감: 42, 양털: 56 });
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 300 }, CLOTH], RECIPES), 5, { stop, poll: 10 });
  await runner.run();
  assert.ok(api.readingDuringGather >= 3);
  assert.deepEqual(api.commands, ['execute_gathering', 'stop_action', ['complete_altering_work', '옷감+']]);
});

test('a dialogue pause resumes on free activity reads', async () => {
  const api = new FakeConnector();
  const events = [];
  const runner = await start(api, new Plan([STEEL], RECIPES), 0, { emit: (state, text, data = {}) => events.push([state, data]), poll: 1 });
  const answers = [{ dialogue: { IsWaitingForSelection: true } }, { dialogue: { IsWaitingForSelection: false } }];
  runner.activity = async () => answers.shift();
  await runner.pause('dialogue', true);
  assert.deepEqual(events, [['blocked', { kind: 'dialogue', manual: false }], ['running', { resumed: true }]]);
});

test('a changed character stops the run before any paid call; the detail says what was read (no names)', async () => {
  const api = new FakeConnector();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 50);
  api.who = async () => '2090|other';
  await assert.rejects(runner.run(), (e) => /캐릭터/.test(e.message) && e.detail === '시작 1000|test · 받은 값 2090|other · 다시 읽은 값 2090|other');
  assert.deepEqual(api.commands, []);
});

test('one odd character read is read again a moment later and the run goes on (user 12-01)', async () => {
  const api = new FakeConnector();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5);
  let reads = 0;
  api.who = async () => (reads++ === 1 ? '2090|other' : '1000|test');
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.equal(api.paid, 1);
});

// the mobingi-addon host's game broker (docs/game-broker-design.md): reads may come from a cache of at least 5 s unless
// asked fresh. The character check and the wing balance around paid calls must never take a cached value.
class Brokered extends FakeConnector {
  constructor() {
    super();
    this.reads = [];                           // [command, fresh] in order, paid calls too
    this.real = '1000|test';                   // the character in the game now
    this.cached = { who: '1000|test', wings: null };
  }
  async who({ fresh = false } = {}) {
    this.reads.push(['get_my_info', fresh]);
    if (fresh) this.cached.who = this.real;
    return this.cached.who;
  }
  async call(command, body = null, { fresh = false, ...rest } = {}) {
    if (command === 'get_currencies') {
      this.reads.push([command, fresh]);
      const now = await super.call(command, body, rest);
      if (fresh || !this.cached.wings) this.cached.wings = now;
      return this.cached.wings;
    }
    if (command.startsWith('execute_')) this.reads.push([command, false]);
    return super.call(command, body, rest);
  }
}

test('broker: before every paid call the character and the wings are read fresh; every balance read is fresh', async () => {
  const api = new Brokered();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5);
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  const paidAt = api.reads.findIndex(([c]) => c === 'execute_altering');
  assert.ok(paidAt > 0);
  assert.deepEqual(api.reads.slice(0, paidAt).slice(-3), [['get_my_info', true], ['get_currencies', true], ['get_my_info', true]]);
  assert.ok(api.reads.filter(([c]) => c === 'get_currencies').every(([, fresh]) => fresh));
  assert.deepEqual(api.reads[0], ['get_my_info', true]);          // the start's fingerprint
  assert.equal(await runner.wings(), 45);                          // measured, not the cache's 50
});

test('broker: a character changed under a cache still saying the old one is caught before the paid call', async () => {
  const api = new Brokered();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 50);
  api.real = '2090|other';                                         // the cache keeps answering 1000|test
  await assert.rejects(runner.run(), (e) => /캐릭터/.test(e.message) && e.detail.endsWith('다시 읽은 값 2090|other'));
  assert.deepEqual(api.commands, []);
});

test('the worker speaks the old pipe: request line in, status lines, then ended with the measured spend', async () => {
  const api = new FakeConnector();
  const child = spawnWorker({ api, poll: 1 });
  const lines = [];
  createInterface({ input: child.stdout }).on('line', (l) => lines.push(JSON.parse(l)));
  const closed = new Promise((r) => child.on('close', r));
  child.stdin.write(`${JSON.stringify({ goals: [{ ...STEEL, quantity: 186 }], budget: 5 })}\n`);
  await closed;
  await sleep(5);
  const ended = lines.at(-1);
  assert.equal(ended.state, 'ended');
  assert.equal(ended.text, '비축 목표를 달성했습니다.');
  assert.equal(ended.spent, 5);
  assert.equal(ended.attempts, 1);
  assert.equal(ended.outcome, 'done');
  assert.ok(lines.some((l) => l.state === 'progress' && l.percent === 100));
});

// the user's run 2026-12-01: the list said 옷감+ was finished, the collect said "The specified facility has no
// completed altering work to collect." and the run ended with that English on screen
class NotReady extends FakeConnector {
  constructor(refusals, error = 'no_completed_work_at_facility') { super(); this.refusals = refusals; this.error = error; }
  async call(command, body) {
    if (command === 'complete_altering_work' && this.refusals > 0) {
      this.refusals -= 1;
      this.commands.push(command);
      return { error: this.error, message: 'The specified facility has no completed altering work to collect.' };
    }
    return super.call(command, body);
  }
}
const ENGLISH = /[A-Za-z]{4,}/;

test('a collect refused as not ready pauses (free: every retryFree), looks again and goes on', async () => {
  const api = new NotReady(2);
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1, retryFree: 7 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.deepEqual(api.commands, ['execute_altering', 'complete_altering_work', 'complete_altering_work', 'complete_altering_work']);
  assert.equal(api.paid, 1);
  const retries = events.filter((e) => e.kind === 'retry');
  assert.deepEqual(retries.map((e) => [e.state, e.retry, e.manual, e.taken]), [['blocked', 1, false, undefined], ['blocked', 2, false, undefined]]);
  for (const e of retries) {
    assert.match(e.text, /수령할 완료 가공 없음 · 다시 시도합니다/);
    assert.doesNotMatch(e.text, ENGLISH);
    assert.match(e.detail, /^no_completed_work_at_facility: The specified facility/);
    assert.ok(e.next - Date.now() <= 7);
  }
  assert.ok(events.some((e) => e.state === 'running' && e.resumed));
});

test('a collect that stays refused never ends the run by itself; the user stop ends it', async () => {
  const api = new NotReady(Infinity);
  const stop = new Flag();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5, { poll: 1, stop });
  const finished = runner.run();
  // by count, not by time (12-05: a loaded build machine made fewer than 10 in 150 ms, the assert threw before the
  // stop and the run held the test file open for 45 min); the stop is always sent
  const collects = () => api.commands.filter((c) => c === 'complete_altering_work').length;
  try {
    const deadline = Date.now() + 10000;
    while (collects() <= 10 && Date.now() < deadline) await sleep(5);
    assert.ok(collects() > 10, `collects: ${collects()}`);
  } finally {
    stop.set();
  }
  assert.equal(await finished, '시나리오를 중지했습니다.');
  assert.equal(api.paid, 1);
});

// 2026-12-01 17:49: the game answered "loading" to a free read during a gather's map change and the run ended
class Loading extends FakeConnector {
  constructor(loads) { super(); this.loads = loads; }
  async call(command, body, o = {}) {
    if (command === 'get_activity' && this.loads > 0) {
      this.loads -= 1;
      const refusal = { error: 'loading', message: 'This command is only available while in-game. Game is currently loading.' };
      if (o.allowError) return refusal;
      throw new GameError(refusal.error, refusal.message, refusal);
    }
    return super.call(command, body);
  }
}

test('loading on a free read pauses (no wings, no paid call meanwhile) and goes on', async () => {
  const api = new Loading(3);
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  const retries = events.filter((e) => e.kind === 'retry');
  assert.deepEqual(retries.map((e) => [e.text, e.retry]), [['게임 로딩 · 다시 시도합니다.', 1], ['게임 로딩 · 다시 시도합니다.', 2], ['게임 로딩 · 다시 시도합니다.', 3]]);
  assert.ok(retries.every((e) => e.quiet === true));          // clears by itself: no toast, info, webhook after 10 min (12-02)
  assert.equal(api.paid, 1);
  assert.equal(api.commands[0], 'execute_altering');
});

test('zeroed vitals while loading (who -> null) pause as loading, not as a changed character', async () => {
  const api = new FakeConnector();
  let blanks = 0;
  api.who = async () => (blanks++ >= 2 && blanks <= 4 ? null : '1000|test');
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.ok(events.some((e) => e.kind === 'retry' && e.text === '게임 로딩 · 다시 시도합니다.'));
  assert.equal(api.paid, 1);
});

// a paid call refused "loading": the wings measured before and after decide the wait
class PaidLoading extends FakeConnector {
  constructor(refusals, charge) { super(); this.refusals = refusals; this.charge = charge; this.taken = 0; }
  async call(command, body, o = {}) {
    if (command === 'get_currencies') return [{ DisplayName: WING, Amount: 100 - this.paid * 5 - this.taken }];
    if (command === 'execute_altering' && this.refusals > 0) {
      this.refusals -= 1;
      this.commands.push(command);
      this.taken += this.charge;
      return { error: 'loading', message: 'Game is currently loading.' };
    }
    return super.call(command, body, o);
  }
}

test('a paid refusal that took wings waits longer each time (measured); one that took none every retryFree and is not counted', async () => {
  for (const [charge, waits, budget] of [[5, [1, 2, 3, 3], 25], [0, [9, 9, 9, 9], 5]]) {
    const api = new PaidLoading(4, charge);
    const events = [];
    const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), budget,
      { emit: (state, text, data = {}) => events.push({ state, text, at: Date.now(), ...data }), poll: 1, retryFree: 9 });
    assert.equal(await runner.run(), '비축 목표를 달성했습니다.', `charge ${charge}`);
    const retries = events.filter((e) => e.kind === 'retry');
    assert.deepEqual(retries.map((e) => e.taken), Array(4).fill(charge || undefined));
    retries.forEach((e, i) => assert.ok(Math.abs(e.next - e.at - waits[i]) <= 2, `charge ${charge} wait ${i}: ${e.next - e.at}`));
    assert.equal(api.commands.filter((c) => c === 'execute_altering').length, 5);
  }
});

test('"not now" (invalid_state / not_available) pauses and goes on when it clears (user 12-01)', async () => {
  for (const code of ['invalid_state', 'not_available']) {
    const api = new PaidLoading(2, 0);
    const call = api.call.bind(api);
    api.call = async (command, body, o) => {
      const result = await call(command, body, o);
      return result?.error === 'loading' ? { error: code, message: 'Not available right now.' } : result;
    };
    const events = [];
    const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
      { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
    assert.equal(await runner.run(), '비축 목표를 달성했습니다.', code);
    const retries = events.filter((e) => e.kind === 'retry');
    assert.deepEqual(retries.map((e) => e.text), Array(2).fill('강철괴 · 지금 상태에서는 할 수 없습니다 · 게임 화면을 확인해 주세요. 풀리면 다시 진행합니다.'));
    assert.ok(retries.every((e) => e.detail.startsWith(`${code}: `)));
  }
});

// queue_full (user 12-01): make room, no pause, no webhook
class Full extends FakeConnector {
  constructor(works) { super(); this.fullWorks = works; }
  async call(command, body, o) {
    if (command === 'execute_altering' && this.fullWorks) {
      this.commands.push(command);
      this.works = this.fullWorks();
      this.fullWorks = null;
      return { error: 'queue_full', message: 'The facility queue is full.' };
    }
    return super.call(command, body, o);
  }
}

test('queue_full with a finished work there: it is collected at once (free), no pause', async () => {
  const api = new Full(() => [...queue(METAL, '강철괴', false, 6), ...queue(METAL, '강철괴', true, 1)]);
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.deepEqual(api.commands, ['execute_altering', 'complete_altering_work']);
  assert.ok(!events.some((e) => e.state === 'blocked'));
  assert.ok(events.some((e) => e.text === '강철괴 · 수령 (가공 대기열 자리 만들기)' && /^queue_full: /.test(e.detail)));
});

test('queue_full with all 7 working: a quiet wait (tooltip says when), then the soonest is collected', async () => {
  const working = () => queue(METAL, '강철괴', false, 7).map((w, i) => ({ ...w, RemainingSeconds: i ? 60 : 0.03 }));
  const api = new Full(working);
  const read = api.call.bind(api);
  let readyAt = null;
  api.call = async (command, body, o) => {
    if (command === 'get_altering_works' && api.works.length === 7) {
      readyAt ??= Date.now() + 30;
      if (Date.now() >= readyAt) api.works[0] = { ...api.works[0], IsCompleted: true, RemainingSeconds: 0 };
    }
    return read(command, body, o);
  };
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.deepEqual(api.commands, ['execute_altering', 'complete_altering_work']);
  assert.ok(!events.some((e) => e.state === 'blocked'));
  assert.ok(events.some((e) => e.state === 'note' && e.text === '강철괴 · 대기열 가득 · 가장 빠른 완료 1분 뒤'));
  assert.equal(api.paid, 0);
});

test('a paid refusal that took wings counts toward the limit: the limit still ends the run', async () => {
  const api = new PaidLoading(Infinity, 5);
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 15, { poll: 1 });
  await assert.rejects(runner.run(), (e) => e instanceof End && e.code === 'limit');
  assert.equal(api.commands.filter((c) => c === 'execute_altering').length, 3);
});

test('other refusals end with Korean; an unknown code says so, its text only in the detail', async () => {
  for (const [error, expected] of [['not_in_field', /집 안에서는 할 수 없습니다/], ['brand_new_code', /게임이 요청을 거절했습니다/]]) {
    const api = new NotReady(1, error);
    const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5, { poll: 1 });
    await assert.rejects(runner.run(), (e) => expected.test(e.message) && !ENGLISH.test(e.message.replace(error, '')) &&
      e.detail.startsWith(`${error}: The specified`));
  }
});

test('words.failure: connector exits and refusals in Korean, the raw message as detail', () => {
  const words = require('../src/runner/words');
  assert.deepEqual(words.failure(new MMError('get_items -> exit 5 (disconnected)')),
    { text: '게임 연결이 끊겼습니다. 게임 실행과 MM AI 에이전트 설정을 확인해 주세요.', detail: 'get_items -> exit 5 (disconnected)' });
  assert.equal(words.failure(new GameError('not_in_field', 'You are in housing')).text, '집 안에서는 할 수 없습니다. 필드로 나가 주세요.');
  assert.equal(words.failure(new MMError('MabinogiMobile_CLI.exe를 찾지 못했습니다.')).detail, null);
  assert.deepEqual(words.failure(new Error('socket hang up')), { text: '게임 응답을 확인하지 못했습니다.', detail: 'socket hang up' });
});

test('the ended line says why: limit (wing limit reached) / problem (a changed character)', async () => {
  const ended = async (api, budget) => {
    const child = spawnWorker({ api, poll: 1 });
    const lines = [];
    createInterface({ input: child.stdout }).on('line', (l) => lines.push(JSON.parse(l)));
    const closed = new Promise((r) => child.on('close', r));
    child.stdin.write(`${JSON.stringify({ goals: [{ ...STEEL, quantity: 186 }], budget })}\n`);
    await closed;
    await sleep(5);
    return lines.at(-1);
  };
  assert.equal((await ended(new FakeConnector(), 0)).outcome, 'limit');
  const other = new FakeConnector();
  let reads = 0;
  other.who = async () => (reads++ < 2 ? '1000|test' : '2090|other');
  const line = await ended(other, 50);
  assert.equal(line.outcome, 'problem');
  assert.match(line.text, /캐릭터/);
});

test('the worker refuses a budget it cannot read, before reading the game', async () => {
  const api = new FakeConnector();
  const child = spawnWorker({ api, poll: 1 });
  const lines = [];
  createInterface({ input: child.stdout }).on('line', (l) => lines.push(JSON.parse(l)));
  const closed = new Promise((r) => child.on('close', r));
  child.stdin.write(`${JSON.stringify({ goals: [STEEL], budget: 10005 })}\n`);
  await closed;
  await sleep(5);
  assert.deepEqual(lines.map((l) => [l.state, l.spent]), [['ended', null]]);
  assert.match(lines[0].text, /날개 한도/);
  assert.deepEqual(api.commands, []);
});

test('payloadList: a bare list, the one list inside, or null', () => {
  assert.deepEqual(payloadList([1]), [1]);
  assert.deepEqual(payloadList({ items: [] }), []);
  assert.equal(payloadList({ a: [], b: [] }), null);
  assert.equal(payloadList({ ok: true }), null);
});

// the bag (user 12-01): HEAVY 90 % no gathering, FULL 95 % (or overweight) a red pause until under 90 %
const until = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timed out'); await sleep(2); }
};

test('bag at 95 % or more: a red pause (no paid call), shown again as the percent changes, gone under 90 %', async () => {
  const api = new FakeConnector();
  api.bag = 96.4;
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
  const finished = runner.run();
  await until(() => events.some((e) => e.kind === 'weight'));
  api.bag = 0;                  // a loading game's zeros: ignored
  await sleep(10);
  api.bag = 92.2;
  await until(() => events.filter((e) => e.kind === 'weight').length === 2);
  assert.deepEqual(api.commands, []);
  api.bag = 89.9;
  assert.equal(await finished, '비축 목표를 달성했습니다.');
  assert.deepEqual(events.filter((e) => e.kind === 'weight').map((e) => [e.state, e.text, e.manual, e.again]), [
    ['blocked', '가방 무게 96% · 90% 아래로 줄이면 다시 진행합니다.', false, false],
    ['blocked', '가방 무게 92% · 90% 아래로 줄이면 다시 진행합니다.', false, true]]);
  assert.ok(events.some((e) => e.state === 'running' && e.resumed));
  assert.equal(api.paid, 1);
});

test('an overweight answer pauses as at 95 % - not a refusal, not an end', async () => {
  class Over extends FakeConnector {
    async call(command, body) {
      if (command === 'execute_altering' && !this.over) {
        this.over = true;
        const made = await super.call(command, body);
        this.bag = 93;
        return made && { error: 'overweight', message: 'Your inventory is too heavy.' };
      }
      return super.call(command, body);
    }
  }
  const api = new Over();
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 10,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
  const finished = runner.run();
  await until(() => events.some((e) => e.kind === 'weight'));
  assert.equal(events.find((e) => e.kind === 'weight').text, '가방 무게 95% · 90% 아래로 줄이면 다시 진행합니다.');
  assert.match(events.find((e) => e.kind === 'weight').detail ?? '', /^overweight: /);
  api.bag = 40;
  assert.equal(await finished, '비축 목표를 달성했습니다.');
  assert.equal(api.commands.filter((c) => c === 'execute_altering').length, 1);
});

test('90 % to 95 %: no gathering (the note says so); nothing else to do and nothing queued -> the red pause', async () => {
  const api = new FakeConnector();
  api.stock.clear();
  api.bag = 92;
  const events = [];
  const stop = new Flag();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 50,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1, stop });
  const finished = runner.run();
  await until(() => events.some((e) => e.kind === 'weight'));
  stop.set();
  assert.equal(await finished, '시나리오를 중지했습니다.');
  assert.deepEqual(api.commands, []);
  assert.ok(events.some((e) => e.state === 'note' && e.text === '가방 무게 92% · 채집 쉼'));
  assert.equal(events.find((e) => e.kind === 'weight').text, '가방 무게 92% · 90% 아래로 줄이면 다시 진행합니다.');
});

test('90 % to 95 % with work in the queue: waits quietly (no pause)', async () => {
  const api = new FakeConnector();
  api.stock.clear();
  api.works = queue(METAL, '강철괴', false, 1);
  api.bag = 91;
  const events = [];
  const stop = new Flag();
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 50,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1, stop });
  const finished = runner.run();
  await until(() => events.filter((e) => e.state === 'work').length >= 3);
  stop.set();
  await finished;
  assert.deepEqual(api.commands, []);
  assert.ok(!events.some((e) => e.state === 'blocked'));
});

test('a gather running stops (free) when the bag reaches 90 %', async () => {
  const doneGathering = new Flag();
  const stop = new Flag();
  class Heavy extends FakeConnector {
    async call(command, body) {
      if (command === 'get_gatherable_items') return [{ DisplayName: body, ToolOk: true }];
      if (command === 'execute_gathering') {
        this.commands.push(command);
        this.paid += 1;
        this.bag = 90.5;
        if (!await doneGathering.wait(2000)) throw new Error('gathering was not stopped');
        stop.set();
        throw new MMError('execute_gathering -> exit 3 (canceled)');
      }
      if (command === 'stop_action') { this.commands.push(command); doneGathering.set(); return { message: 'Stopped' }; }
      return super.call(command, body);
    }
  }
  const api = new Heavy();
  api.stock.clear();
  const runner = await start(api, new Plan([STEEL], RECIPES), 10, { stop, poll: 2 });
  await runner.run();
  assert.deepEqual(api.commands, ['execute_gathering', 'stop_action']);
});

// in-game popups (user 12-02): the user closes them / revives - the app only notices, never closes or picks for them
class Popup extends FakeConnector {
  constructor(kind, times) { super(); this.kind = kind; this.times = times; this.down = 0; }
  async call(command, body, o = {}) {
    if (command === 'get_activity' && this.down > 0) { this.down -= 1; return { combatState: { IsDead: false, IsReviving: true } }; }
    if (command === 'execute_altering' && this.times > 0) {
      this.times -= 1;
      this.commands.push(command);
      return { error: 'blocked', kind: this.kind, message: 'A blocking UI is covering the screen.' };
    }
    return super.call(command, body, o);
  }
}

test('the AI 연속 실행 확인 창: tried again every retryFree (no wings taken) until closed, then goes on', async () => {
  const api = new Popup('continuous_run_limit', 3);
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1, retryFree: 3 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.equal(api.commands.filter((c) => c === 'execute_altering').length, 4);
  const retries = events.filter((e) => e.kind === 'retry');
  assert.deepEqual(retries.map((e) => [e.text, e.manual, e.taken]),
    Array(3).fill(['강철괴 · AI 연속 실행 확인 창 · 닫으면 다시 진행합니다.', true, undefined]));
  assert.ok(retries.every((e) => !e.quiet));                  // needs a person: toast, warn, webhook at once
  assert.ok(retries.every((e) => e.detail.startsWith('kind continuous_run_limit · blocked: ')));
  assert.ok(events.some((e) => e.state === 'running' && e.resumed));
});

test('☰ 인게임 팝업 닫고 재개 tries again at once', async () => {
  const api = new Popup('continuous_run_limit', 1);
  const resume = new Flag();
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1, retryFree: 60000, resume });
  const finished = runner.run();
  await until(() => events.some((e) => e.kind === 'retry'));
  resume.set();
  assert.equal(await finished, '비축 목표를 달성했습니다.');
});

test('부활: a call blocked as dead waits on free reads until the character is up (no paid call meanwhile)', async () => {
  const api = new Popup('dead', 1);
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 10,
    { emit: (state, text, data = {}) => {
      events.push({ state, text, ...data });
      if (data.kind === 'retry') api.down = 3;
    }, poll: 1 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.equal(api.commands.filter((c) => c === 'execute_altering').length, 2);
  const waits = events.filter((e) => e.kind === 'retry');
  assert.deepEqual(waits.map((e) => [e.text, e.manual, e.next]), [['강철괴 · 캐릭터 쓰러짐 · 부활하면 다시 진행합니다.', true, undefined]]);
  assert.equal(api.down, 0);
});

test('부활: down before a paid call (free read) -> the same wait, nothing sent', async () => {
  const api = new Popup('dead', 0);
  api.down = 1;                 // the step's first read: down; then the wait's reads: up
  const events = [];
  const runner = await start(api, new Plan([{ ...STEEL, quantity: 186 }], RECIPES), 5,
    { emit: (state, text, data = {}) => events.push({ state, text, ...data }), poll: 1 });
  assert.equal(await runner.run(), '비축 목표를 달성했습니다.');
  assert.equal(events.find((e) => e.kind === 'retry').text, '캐릭터 쓰러짐 · 부활하면 다시 진행합니다.');
  assert.equal(api.paid, 1);
});
