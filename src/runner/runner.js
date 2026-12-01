// runner.js - runs a stockpile scenario through the connector. A port of the first runner's scenario_runner.py
// (user 2026-12-01: no Python in the app); its threads become async code, its rules stay:
// - paid calls (execute_*, 정령의 날개 5 each): before each one the budget (attempts x 5 must stay within it), the
//   balance and the same character are checked; a count above the facility limit is refused by the connector before
//   it charges, so that attempt is not counted
// - a stop: once = finish the current work, start nothing new; twice ("force") = ask the game to stop it now
// - a popup / loading pauses; a dialogue clears by itself, the others wait for 재개 (resume)
// - the character (bag max weight | class) must stay the one it started with, or it ends
'use strict';

const { Plan, Counter, PRODUCTS, CRAFT_ITEMS, BRANCH, TANNIN, COLHEN_WAYPOINT, COLHEN_LOG } = require('./stockpile');
const words = require('./words');

const COST = 5;
const MAX_BUDGET = 10000;
const MAX_CRAFT_REQUEST = 2147483647;
const DONE = '비축 목표를 달성했습니다.';

// code: 'limit' = the wing limit or balance was reached (main.js: a 중단 alert, sent once); detail: the game's own
// words for the app log only (words.js - the message itself is always Korean)
class End extends Error {
  constructor(message, code = null, detail = null) { super(message); this.code = code; this.detail = detail; }
}

// a collect the game refuses as "nothing finished" right after get_altering_works said finished (seen 2026-11-27 13
// times from the dashboard, 2026-12-01 in a run): look again and retry after these many polls (5 s: 10 s … 2 min,
// about 5 minutes in all), then end
const COLLECT_NOT_READY = new Set(['no_completed_work', 'no_completed_work_at_facility', 'not_completed_yet']);
const COLLECT_WAITS = [2, 4, 6, 12, 12, 24];

// a threading.Event
class Flag {
  constructor() { this.on = false; this.waiters = []; }
  set() { this.on = true; for (const w of this.waiters.splice(0)) w(true); }
  clear() { this.on = false; }
  isSet() { return this.on; }
  // -> true if set within ms
  wait(ms) {
    if (this.on) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (v) => { clearTimeout(timer); resolve(v); };
      const timer = setTimeout(() => { this.waiters = this.waiters.filter((w) => w !== done); resolve(false); }, ms);
      this.waiters.push(done);
    });
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function validateBudget(budget) {
  if (!Number.isInteger(budget) || budget < 0 || budget > MAX_BUDGET || budget % COST) throw new End('정령의 날개 한도를 확인할 수 없습니다.');
  return budget;
}

const dialogue = (activity) => {
  const flags = (activity && activity.dialogue) || activity || {};
  return !!(flags.IsDialoguePlaying || flags.IsWaitingForSelection);
};

async function makePlan(api, goals, recipes) {
  recipes = { ...recipes };
  const names = [...new Set(goals.filter((g) => CRAFT_ITEMS.has(g.item)).map((g) => PRODUCTS[g.item][0]))].sort();
  for (const name of names) {
    const data = await api.call('get_craftable_items', name);
    const recipe = (api.payloadList(data) ?? []).find((row) => row.DisplayName === name);
    if (!recipe || !recipe.Ingredients || !recipe.Ingredients.length || !recipe.ProducedPerCraft) throw new End(`${name} 제작 레시피를 확인할 수 없습니다.`);
    const ingredients = new Counter();
    for (const row of recipe.Ingredients) {
      if (!row.DisplayName || !Number.isInteger(row.Required) || row.Required < 1) throw new End(`${name}의 필요 재료를 확인할 수 없습니다.`);
      ingredients.add(row.DisplayName, row.Required);
    }
    if (!Number.isInteger(recipe.ProducedPerCraft) || recipe.ProducedPerCraft < 1) throw new End(`${name}의 제작 산출 수량을 확인할 수 없습니다.`);
    recipes[name] = { kind: 'craft', inputs: Object.fromEntries(ingredients), per_work: recipe.ProducedPerCraft };
  }
  return new Plan(goals, recipes);
}

class Runner {
  // create with Runner.start(...) (the first reads are async)
  constructor(api, plan, budget, stop, resume, emit, { poll = 5000 } = {}) {
    Object.assign(this, { api, plan, budget, stop, resume, emit, poll });
    this.pending = null;          // the Flag of the action in flight
    this.interrupted = null;
    this.cancelChain = Promise.resolve();
    this.attempts = 0;
    this.billableAttempts = 0;
    this.craftLimits = {};
    this.collectTries = new Map();  // item -> collects refused as not ready in a row (collectNotReady)
    this.atColhen = false;
    this.lastProgress = null;
    this.lastStock = new Counter();
    this.initialWings = null;
    this.outstanding = null;      // a gather still running when its loop ended (Python's executor waits for it)
  }

  static async start(api, plan, budget, stop, resume, emit = () => {}, options) {
    const r = new Runner(api, plan, budget, stop, resume, emit, options);
    r.who = await api.who();
    if (r.who === null) throw new End('현재 캐릭터를 확인할 수 없습니다.');
    r.initialWings = await r.wings();
    return r;
  }

  async validateCharacter(allowLoading = false) {
    const now = await this.api.who();
    if (now === this.who) return true;
    if (now === null && allowLoading) return false;
    throw new End('캐릭터나 접속 상태가 바뀌었습니다.');
  }

  read(command, body = null) { return this.api.call(command, body); }

  async rows(command, body = null) {
    const data = this.api.payloadList(await this.read(command, body));
    if (data === null) throw new End(`${command} 응답을 확인할 수 없습니다.`);
    return data;
  }

  async wings() {
    for (const row of await this.rows('get_currencies')) {
      if (row.DisplayName === this.api.WING && Number.isInteger(row.Amount)) return row.Amount;
    }
    throw new End('정령의 날개 잔액을 확인할 수 없습니다.');
  }

  activity() { return this.read('get_activity'); }

  async snapshot() {
    await this.validateCharacter();
    const stock = new Counter();
    const usable = new Counter();
    for (const row of await this.rows('get_items')) {
      if (!['inventory', 'character_storage', 'account_storage'].includes(row.Location)) continue;
      const name = row.DisplayName;
      const count = row.Count || 0;
      if (name && Number.isInteger(count) && count > 0) {
        stock.add(name, count);
        if (!row.IsLocked) usable.add(name, count);
      }
    }
    const works = await this.rows('get_altering_works');
    this.lastStock = stock;
    const progress = this.plan.progress(stock);
    if (progress !== this.lastProgress) { this.lastProgress = progress; this.emit('progress', '', { percent: progress }); }
    return [stock, usable, works];
  }

  async available(command, field, name) {
    return (await this.rows(command, name)).some((row) => row.DisplayName === name && row[field]);
  }

  async choose(filling = false, snapshot = null, gatheringActive = false) {
    const [stock, usable, works] = snapshot ?? await this.snapshot();
    return this.plan.next(stock, usable, works, (n, after) => this.alterable(n, after),
      (n) => this.available('get_gatherable_items', 'ToolOk', n), filling,
      (n) => this.available('get_craftable_items', 'Craftable', n), this.atColhen, gatheringActive);
  }

  async alterable(name, afterCollection) {
    return (await this.rows('get_alterable_items', name)).some((row) => row.DisplayName === name &&
      (row.Alterable || (afterCollection && ['not_enough_ingredient', 'queue_full'].includes(row.Reason))));
  }

  async action(command, body = null, paid = false, dispatched = null) {
    await this.validateCharacter();
    if (paid) {
      if ((this.billableAttempts + 1) * COST > this.budget || await this.wings() < COST) throw new End('정령의 날개 한도 또는 잔액에 도달했습니다.', 'limit');
      await this.validateCharacter();
    }
    const finished = new Flag();
    if (this.stop.isSet()) throw new End('시나리오를 중지했습니다.');
    if (paid) { this.attempts += 1; this.billableAttempts += 1; }
    this.pending = finished;
    if (dispatched) dispatched.set();
    let result;
    try {
      result = await this.api.call(command, body, { allowError: true });
    } finally {
      this.pending = null;
      finished.set();
    }
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new End(`${command} 결과를 확인할 수 없습니다.`);
    return result;
  }

  // one stop request at a time (Python's cancel_lock)
  interrupt(force = false) {
    const run = this.cancelChain.then(() => this.interruptNow(force));
    this.cancelChain = run.catch(() => {});
    return run;
  }

  async interruptNow(force) {
    const pending = this.pending;
    if (pending === null || pending === this.interrupted || (this.stop.isSet() && !force)) return null;
    await this.validateCharacter();
    if (pending.isSet()) return null;
    const result = await this.api.call('stop_action', null, { allowError: true });
    if (!result || typeof result !== 'object') throw new End('중단 응답을 확인할 수 없습니다.');
    if (!result.error) this.interrupted = pending;
    return result;
  }

  async forceStop() {
    this.stop.set();
    const pending = this.pending;
    if (pending === null) return;
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await this.interrupt(true);
        if (result === null || !result.error) return;
        if (result.error !== 'invalid_state' || attempt === 2) break;
        if (await pending.wait(350)) return;
      }
    } catch (error) {
      if (!(error instanceof End || error instanceof this.api.MMError)) throw error;
      if (!pending.isSet()) this.emit('stop-warning', `중단 요청을 확인할 수 없습니다. 현재 작업이 끝나기를 기다립니다. (${error.message})`);
      return;
    }
    if (!pending.isSet()) this.emit('stop-warning', '게임에서 현재 작업을 중단할 수 없어 완료를 기다립니다.');
  }

  async pause(kind, observable = false) {
    this.atColhen = false;
    this.resume.clear();
    const text = kind === 'loading' ? '게임 로딩을 기다립니다.' : '게임 화면의 팝업을 닫아 주세요.';
    this.emit('blocked', text, { kind, manual: !observable });
    while (!await this.stop.wait(this.poll)) {
      if (!await this.validateCharacter(true)) continue;
      if (dialogue(await this.activity())) continue;
      if (observable || this.resume.isSet()) { this.emit('running', '시나리오를 다시 진행합니다.'); return; }
    }
  }

  async inspect(result, action) {
    const error = result.error;
    if (error === 'blocked') {
      const kind = result.kind || 'unknown';
      if (action.kind === 'alter' && kind !== 'continuous_run_limit') {
        const rows = await this.rows('get_altering_works');
        const facility = this.plan.recipes[this.plan.names[action.name]].facility;
        if (rows.filter((row) => row.FacilityName === facility).length >= 7) return;
      }
      await this.pause(kind, kind === 'loading' || (kind !== 'continuous_run_limit' && dialogue(await this.activity())));
    } else if (error || ['stopped_by_user', 'stopped'].includes(result.result)) {
      const { text, detail } = words.refusal(result);
      throw new End(`${action.name} · ${text}`, null, detail);
    } else if (action.kind === 'alter' && result.result !== 'started') {
      throw new End(`${action.name} 가공 등록 결과를 확인할 수 없습니다.`);
    } else if (action.kind === 'gather' && !result.gained) {
      throw new End(`${action.name} 채집 수량을 확인할 수 없습니다.`);
    }
  }

  async gather(action) {
    const startingCount = this.lastStock.get(action.name);
    if (![COLHEN_WAYPOINT, COLHEN_LOG].includes(action.name) || action.route === 'via') this.atColhen = false;
    const dispatched = new Flag();
    let done = false;
    const future = this.action('execute_gathering', { displayName: action.name }, true, dispatched);
    this.outstanding = future.catch(() => {});
    future.then(() => { done = true; }, () => { done = true; });
    let interrupted = false;
    let result;
    try {
      while (!done) {
        const tick = await Promise.race([future.then(() => false, () => false), sleep(this.poll).then(() => true)]);
        if (!tick || done) break;
        if (interrupted || !dispatched.isSet() || this.stop.isSet()) continue;
        const snapshot = await this.snapshot();
        const next = await this.choose(false, snapshot, true);
        if (['collect', 'alter', 'craft', 'done'].includes(next.kind) || this.gatherDone(action, snapshot)) {
          const stopped = await this.interrupt();
          interrupted = stopped !== null && !stopped.error;
        }
      }
      try {
        result = await future;
      } catch (error) {
        if (!(error instanceof this.api.MMError) || !(interrupted || this.stop.isSet()) || !error.message.includes('execute_gathering -> exit 3 (')) throw error;
        result = { error: 'canceled' };
      }
    } finally {
      if (dispatched.isSet() && !done && !interrupted) await this.interrupt().catch(() => {});
    }
    if (this.stop.isSet()) return;
    if (!interrupted || !['canceled', undefined, null].includes(result.error)) await this.inspect(result, action);
    if (action.name === COLHEN_WAYPOINT && (action.route === 'via' || [BRANCH, TANNIN].some((n) => this.plan.gatherModes.get(n) === 'fast')) &&
        [undefined, null, 'canceled'].includes(result.error) && !this.stop.isSet()) {
      const gained = (await this.snapshot())[0].get(action.name) > startingCount;
      if (gained) {
        this.atColhen = (await this.read('get_current_environment')).GameSpaceDisplayName === '콜헨';
        if (action.route === 'via' && !this.atColhen) throw new End('상급 통나무+를 채집했지만 콜헨 도착을 확인할 수 없습니다.');
      }
    }
  }

  gatherDone(action, snapshot) {
    const usable = snapshot[1];
    const tracked = action.byproduct || action.name;
    const shortage = this.plan.gathering(...snapshot)[0];
    return !shortage.has(tracked) || (action.count > 0 && usable.get(action.name) >= action.count);
  }

  async craft(action) {
    const bag = await this.read('get_inventory');
    const current = bag.CurrentInventoryWeightAsDecimal ?? bag.CurrentInventoryWeight;
    const limit = bag.MaxInventoryWeightAsDecimal ?? bag.MaxInventoryWeight;
    if (typeof current !== 'number' || typeof limit !== 'number' || limit <= 0) throw new End('제작 전 가방 무게를 확인할 수 없습니다.');
    if (current >= limit) throw new End('가방이 가득 찼습니다.');
    const count = Math.min(action.count, this.craftLimits[action.name] ?? MAX_CRAFT_REQUEST);
    const before = this.lastStock.get(action.name);
    const result = await this.action('execute_crafting', { displayName: action.name, craftCount: count }, true);
    if (this.stop.isSet()) return;
    const ceiling = result.maxCount;
    if (result.error === 'invalid_count' && Number.isInteger(ceiling) && ceiling > 0 && ceiling < count) {
      // the connector refuses a count above the facility limit before spending wings
      this.billableAttempts -= 1;
      this.craftLimits[action.name] = ceiling;
      return;
    }
    await this.inspect(result, action);
    if (result.error === 'blocked' || this.stop.isSet()) return;
    if (result.result !== 'completed') throw new End(`${action.name} 제작 결과를 확인할 수 없습니다.`);
    if ((await this.snapshot())[0].get(action.name) <= before && !await this.stop.wait(this.poll)) {
      if ((await this.snapshot())[0].get(action.name) <= before) throw new End(`${action.name} 제작 후 재고 증가를 확인할 수 없습니다.`);
    }
  }

  // a collect refused as not ready (free): wait, then the loop reads the works again; -> true to go on.
  // Ends after COLLECT_WAITS; a collect that goes through starts the count over.
  async collectNotReady(result, action) {
    if (!COLLECT_NOT_READY.has(result.error)) {
      if (!result.error) this.collectTries.delete(action.name);
      return false;
    }
    const tries = (this.collectTries.get(action.name) ?? 0) + 1;
    const detail = words.refusal(result).detail;
    if (tries > COLLECT_WAITS.length) throw new End(`${action.name} · 수령이 계속 거절됩니다. 게임에서 가공 시설을 확인해 주세요.`, null, detail);
    this.collectTries.set(action.name, tries);
    this.emit('running', `${action.name} · 수령할 완료 가공이 없음 — 다시 확인 중`, { detail });
    await this.stop.wait(COLLECT_WAITS[tries - 1] * this.poll);
    return true;
  }

  async run() {
    try {
      return await this.loop();
    } finally {
      if (this.outstanding) await this.outstanding;      // a gather still running ends first (as the Python executor)
    }
  }

  async loop() {
    let filling = true;
    let notifiedPowder = 0;
    while (!this.stop.isSet()) {
      if (dialogue(await this.activity())) { await this.pause('dialogue', true); continue; }
      const snapshot = await this.snapshot();
      const action = await this.choose(filling, snapshot);
      if (action.kind === 'done') return DONE;
      if (action.kind === 'stalled') {
        if (action.name === TANNIN) return `타닌 가루가 ${action.count}개 부족합니다. 나뭇가지를 직접 분해한 뒤 다시 시작해 주세요.`;
        if (action.name) return `${action.name} 부산물을 얻을 수 있는 채집 대상을 시나리오에서 찾지 못했습니다.`;
        return '진행할 수 있는 제작·가공·채집이 없습니다.';
      }
      if (action.kind === 'decompose' && action.count !== notifiedPowder) {
        notifiedPowder = action.count;
        this.emit('manual', `타닌 가루가 ${action.count}개 부족합니다. 나뭇가지를 직접 분해해 주세요.`);
      }
      if (action.kind === 'wait' || action.kind === 'decompose') {
        this.emit('work', '', { path: this.plan.taskPath(action, ...snapshot) });
        filling = false;
        await this.stop.wait(this.poll);
        continue;
      }
      const label = { alter: '가공 등록', collect: '수령', gather: '채집', craft: '제작' }[action.kind];
      this.emit('running', `${action.name} · ${label}`, { path: this.plan.taskPath(action, ...snapshot) });
      if (action.kind === 'gather') {
        filling = false;
        await this.gather(action);
      } else if (action.kind === 'craft') {
        this.atColhen = false;
        await this.craft(action);
      } else {
        this.atColhen = false;
        const command = action.kind === 'alter' ? 'execute_altering' : 'complete_altering_work';
        const result = await this.action(command, { displayName: action.name }, action.kind === 'alter');
        if (this.stop.isSet()) break;
        if (action.kind === 'collect' && await this.collectNotReady(result, action)) continue;
        await this.inspect(result, action);
        const product = this.plan.names[action.name];
        if (filling !== true && product) filling = this.plan.recipes[product].facility;
      }
    }
    return '시나리오를 중지했습니다.';
  }
}

// a whole run: { goals, budget } -> emits progress / running / work / blocked / manual / stop-warning, then returns
// { text, spent, attempts, outcome } (spent = the wings actually gone, measured - null if it could not be read;
// outcome = 'done' goals reached | 'stopped' the user's stop | 'limit' wing limit/balance | 'problem' anything else)
async function runScenario({ api, request, recipes, stop, resume, emit, poll, onRunner = () => {} }) {
  const goals = request.goals.filter((g) => g.enabled !== false);
  if (!goals.length) throw new End('실행할 목표를 선택해 주세요.');
  const budget = validateBudget(request.budget);
  const plan = await makePlan(api, goals, recipes);
  const runner = await Runner.start(api, plan, budget, stop, resume, emit, { poll });
  onRunner(runner);
  let text, outcome, detail = null;
  try {
    text = await runner.run();
    outcome = stop.isSet() ? 'stopped' : text === DONE ? 'done' : 'problem';
  } catch (error) {
    if (!(error instanceof End || error instanceof api.MMError || error instanceof api.GameError)) throw error;
    const said = error instanceof End ? { text: error.message, detail: error.detail } : words.failure(error);
    text = stop.isSet() ? '시나리오를 중지했습니다.' : said.text;
    detail = said.detail;
    outcome = stop.isSet() ? 'stopped' : error.code === 'limit' ? 'limit' : 'problem';
  }
  await runner.cancelChain;
  let spent = null;
  try {
    await runner.validateCharacter();
    spent = runner.attempts ? Math.max(0, runner.initialWings - await runner.wings()) : 0;
  } catch (error) {
    if (!(error instanceof End || error instanceof api.MMError || error instanceof api.GameError)) throw error;
  }
  return { runner, text, spent, attempts: runner.attempts, outcome, detail };
}

module.exports = { Runner, End, Flag, makePlan, validateBudget, runScenario, dialogue, COST, MAX_BUDGET };
