// runner.js - runs a stockpile scenario through the connector. A port of the first runner's scenario_runner.py
// (user 2026-12-01: no Python in the app); its threads become async code, its rules stay:
// - paid calls (execute_*, 정령의 날개 5 each): before each one the budget (attempts x 5 must stay within it), the
//   balance and the same character are checked; a count above the facility limit is refused by the connector before
//   it charges, so that attempt is not counted
// - a stop: once = finish the current work, start nothing new; twice ("force") = ask the game to stop it now
// - a popup / loading pauses; a dialogue clears by itself, the others wait for 재개 (resume)
// - the character (bag max weight | class) must stay the one it started with, or it ends
'use strict';

const { Plan, Action, Counter, PRODUCTS, CRAFT_ITEMS, ALTER_RECIPES, BRANCH, TANNIN, COLHEN_WAYPOINT, COLHEN_LOG,
  productOf } = require('./stockpile');
const goalTree = require('../goal-tree');
// any catalog item's 가공 recipe (user 12-07) - src/catalog.json, read when a goal needs it
let catalogData = null;
const catalog = () => (catalogData ??= require('../catalog.json'));
const words = require('./words');

const COST = 5;
const MAX_BUDGET = 10000;
const MAX_CRAFT_REQUEST = 2147483647;
const DONE = '비축 목표를 달성했습니다.';
const DONE_COUNT = '목표를 달성했습니다.';      // a run of 횟수 수행 goals only (user 12-07)

// code: 'limit' = the wing limit or balance was reached (main.js: a 중단 alert, sent once); detail: the game's own
// words for the app log only (words.js - the message itself is always Korean)
class End extends Error {
  constructor(message, code = null, detail = null) { super(message); this.code = code; this.detail = detail; }
}

// refusals that clear by waiting (user 2026-12-01: "너무 민감하게 중단" - a loading screen ended a run). The run never
// ends on these: it pauses (the widget's red 일시 중지) and tries again (user's rule, 12-01):
// - the refused call took wings (measured: the balance before and after, every time) -> RETRY_CHARGED, step by step,
//   then an hour each; the wings count toward the run's limit as any other, so the limit still ends it
// - it took none -> every RETRY_FREE
// - one that goes through starts the steps over
// Only free reads are sent while waiting - a paid call comes after the loop's free reads went through, so a loading
// game is never sent one.
// - loading: any command while the game loads (seen 2026-12-01 17:49: a free read during a gather's map change)
// - timeout: the game's 9-minute answer limit
// - a collect refused as "nothing finished" right after get_altering_works said finished (2026-11-27 13 times from
//   the dashboard, 2026-12-01 in a run)
const COLLECT_NOT_READY = new Set(['no_completed_work', 'no_completed_work_at_facility', 'not_completed_yet']);
const SECOND = 1000;
const RETRY_CHARGED = [5, 10, 30, 60, 300, 600, 900, 1800, 3600].map((s) => s * SECOND);
const RETRY_FREE = 10 * SECOND;
// retries that clear by themselves - a decision of the app, not a failure (user 12-02): the red pause stays, but no
// toast, the app log at info, and the webhook only once 10 minutes pass unresolved (status { quiet: true }). The rest
// (a popup, 부활, "지금 할 수 없음") need a person: toast, warn, webhook at once.
const SELF_CLEARING = new Set(['loading', 'timeout', ...COLLECT_NOT_READY]);
const READS = '';                 // the retry key of a free read's refusal (an action's is its item name)

// what the widget shows while retrying (name = the item, '' for a free read)
// the in-game popups a paid call can be blocked by (kind), as the user knows them
const POPUPS = { continuous_run_limit: 'AI 연속 실행 확인 창', dead: '캐릭터 쓰러짐' };

function retryText(code, name, kind = null) {
  const at = name ? `${name} · ` : '';
  // user 12-02: a popup the user closes - the app never closes it, it only notices
  if (code === 'blocked') return `${at}${POPUPS[kind] ?? '게임 팝업'} · ${kind === 'dead' ? '부활하면' : '닫으면'} 다시 진행합니다.`;
  if (code === 'loading') return `${at}게임 로딩 · 다시 시도합니다.`;
  if (code === 'timeout') return `${at}게임 응답 시간 초과 · 다시 시도합니다.`;
  // user 12-01: "지금 상태에서는 할 수 없음" (a popup open, …) pauses too
  if (code === 'invalid_state' || code === 'not_available') return `${at}지금 상태에서는 할 수 없습니다 · 게임 화면을 확인해 주세요. 풀리면 다시 진행합니다.`;
  // user 12-10: storage materials cost 분해된 장비 부품 from the bag - the user fills it, then ☰ 재개 (or the next try)
  if (code === TRANSFER_COST) return `${at}분해된 장비 부품이 모자라 창고 재료를 쓸 수 없습니다 · 가방에 채우면 다시 진행합니다.`;
  return `${at}수령할 완료 가공 없음 · 다시 시도합니다.`;
}
// the bag (user 12-01): from HEAVY % nothing is gathered (a gather running stops) - crafts, alters and collects go on;
// from FULL % (or an overweight answer) the run pauses red until the user brings it under HEAVY, read every
// WEIGHT_POLL (free). Crafting does not make the bag lighter (it takes storage materials and puts the product in the
// bag - 2026-11-26 campfire kits 90.1 -> 97.2 %), so at HEAVY with nothing left to make or wait for it pauses red too.
const HEAVY = 90;
const FULL = 95;
const WEIGHT_POLL = 10 * SECOND;
const BASE_CHECK = 5 * 60 * SECOND;   // a run with 양산 goals: how often the other goals alone are looked at (watchBase)
const weightText = (percent) => `가방 무게 ${Math.floor(percent)}% · ${HEAVY}% 아래로 줄이면 다시 진행합니다.`;

function loadingEnd() {
  const end = new End('게임 로딩 중입니다.');
  end.retry = { code: 'loading', key: READS, paid: false };
  return end;
}
function heavyEnd(detail = null) {
  const end = new End('가방이 너무 무겁습니다.', null, detail);
  end.heavy = true;
  return end;
}

const complete = (work) => !!(work.IsCompleted || work.State === 'Completed');
// the seconds until a facility's soonest unfinished work is done, or null
function soonest(works) {
  const left = works.filter((w) => !complete(w)).map((w) => w.RemainingSeconds).filter((s) => Number.isFinite(s) && s > 0);
  return left.length ? Math.min(...left) : null;
}

const TRANSFER_COST = 'insufficient_transfer_cost';
const retryable = (code, kind) => words.TRANSIENT.has(code) || code === TRANSFER_COST || (kind === 'collect' && COLLECT_NOT_READY.has(code));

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
  // -> true if any of the flags is set within ms; one timer, cleared on the first (a race of two wait()s left the
  // loser's timer running - a test file then took 60 s to end)
  static any(flags, ms) {
    if (flags.some((f) => f.on)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (v) => {
        clearTimeout(timer);
        for (const f of flags) f.waiters = f.waiters.filter((w) => w !== done);
        resolve(v);
      };
      const timer = setTimeout(() => done(false), ms);
      for (const f of flags) f.waiters.push(done);
    });
  }
}

const PLACES = ['inventory', 'character_storage', 'account_storage'];      // get_items' rows counted as stock

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function validateBudget(budget) {
  if (!Number.isInteger(budget) || budget < 0 || budget > MAX_BUDGET || budget % COST) throw new End('정령의 날개 한도를 확인할 수 없습니다.');
  return budget;
}

// down: dead or picking a revive option (IsReviving alone blocks paid calls too - memory 2026-11-01)
const downed = (activity) => {
  const flags = (activity && activity.combatState) || activity || {};
  return !!(flags.IsDead || flags.IsReviving);
};

const dialogue = (activity) => {
  const flags = (activity && activity.dialogue) || activity || {};
  return !!(flags.IsDialoguePlaying || flags.IsWaitingForSelection);
};

// the 가공 recipe of a catalog item: work n of its works (the runner's own recipes.json work first)
function alterRecipe(recipes, name, index = 0) {
  const prefer = Object.fromEntries(Object.entries(recipes).filter(([, r]) => r.work).map(([p, r]) => [p, r.work]));
  const ix = goalTree.index(catalog(), prefer);
  const work = ix.all.get(name)?.[index] ?? ix.all.get(name)?.[0];
  if (!work) throw new End(`${name} 가공 레시피를 확인할 수 없습니다.`);
  const [, per, seconds, facility, inputs] = catalog().alter[work];
  return { inputs, per_work: per, seconds, facility, ...(work !== name && { work }) };
}

// the connector's row of recipe n of a craft. Several recipes of a name carry their Variant (season 3) and
// execute_crafting wants it; a recipe the game hides for now (a quest's, a recipe item's) leaves the others their own
// rows, so n is looked up by its ingredients first, then by its Variant - never another recipe in its place.
function craftRow(rows, name, index) {
  if (rows.length < 2 && !index) return rows[0];
  const want = catalog().craft[name]?.[index]?.[1];
  const inputs = (row) => Object.fromEntries((row.Ingredients ?? []).map((i) => [i.DisplayName, i.Required]));
  const same = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
  return (want && rows.find((row) => same(inputs(row), want))) ?? rows.find((row) => row.Variant === index + 1)
    ?? (rows.some((row) => row.Variant) ? undefined : rows[index]);
}

// what a queued work of each name yields (Plan.yieldOf): the catalog's works; bulk = the 대량 가공 of the same name, told
// by a time left longer than the normal work takes at a level 1 facility
function workKinds() {
  const { alter, bulk = {} } = catalog();
  return Object.fromEntries(Object.entries(alter).map(([work, [, per, seconds]]) => [work, { per, ...(bulk[work] && { bulk: bulk[work], over: seconds }) }]));
}

async function makePlan(api, goals, recipes) {
  recipes = { ...recipes };
  const known = (name) => Object.hasOwn(recipes, name) || Object.hasOwn(ALTER_RECIPES, name);
  const crafting = new Map();      // name -> which of its recipes (several share a name: the connector's order)
  for (const g of goals) {
    if (CRAFT_ITEMS.has(g.item)) { crafting.set(PRODUCTS[g.item][0], 0); continue; }
    if (Object.hasOwn(PRODUCTS, g.item)) continue;
    const [name, options] = productOf(g);
    if (g.method === 'craft') crafting.set(name, g.recipe ?? 0);
    if (g.method === 'alter' && (g.recipe || !known(name))) recipes[name] = alterRecipe(recipes, name, g.recipe ?? 0);
    for (const o of g.options) {
      if (o.startsWith('c:') && !crafting.has(options[o])) crafting.set(options[o], 0);
      if (o.startsWith('a:') && !known(options[o])) recipes[options[o]] = alterRecipe(recipes, options[o]);
    }
  }
  for (const [name, index] of [...crafting].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const data = await api.call('get_craftable_items', name);
    const rows = (api.payloadList(data) ?? []).filter((row) => row.DisplayName === name);
    const recipe = craftRow(rows, name, index);
    if (!recipe || !recipe.Ingredients || !recipe.Ingredients.length || !recipe.ProducedPerCraft) throw new End(`${name} 제작 레시피를 확인할 수 없습니다.`);
    const ingredients = new Counter();
    for (const row of recipe.Ingredients) {
      if (!row.DisplayName || !Number.isInteger(row.Required) || row.Required < 1) throw new End(`${name}의 필요 재료를 확인할 수 없습니다.`);
      ingredients.add(row.DisplayName, row.Required);
    }
    if (!Number.isInteger(recipe.ProducedPerCraft) || recipe.ProducedPerCraft < 1) throw new End(`${name}의 제작 산출 수량을 확인할 수 없습니다.`);
    recipes[name] = { kind: 'craft', inputs: Object.fromEntries(ingredients), per_work: recipe.ProducedPerCraft, ...(recipe.Variant && { variant: recipe.Variant }) };
  }
  const plan = new Plan(goals, recipes);
  plan.kinds = workKinds();
  return plan;
}

class Runner {
  // create with Runner.start(...) (the first reads are async)
  constructor(api, plan, budget, stop, resume, emit,
    { poll = 5000, retryCharged = RETRY_CHARGED, retryFree = RETRY_FREE, weightPoll = WEIGHT_POLL, recheck = 3 * SECOND, base = null } = {}) {
    Object.assign(this, { api, plan, budget, stop, resume, emit, poll, retryCharged, retryFree, weightPoll, recheck });
    this.weight = null;           // the bag in % (measureWeight), the last good reading
    this.lastNote = '';
    this.wingsBefore = null;      // the balance read just before the last paid call (refusedCost)
    this.pending = null;          // the Flag of the action in flight
    this.interrupted = null;
    this.cancelChain = Promise.resolve();
    this.attempts = 0;
    this.billableAttempts = 0;
    this.craftLimits = {};
    this.retries = new Map();     // READS or an item -> refusals that clear by waiting, in a row (retry)
    this.full = new Map();        // facility -> { name, until }: its queue answered queue_full with every work still going (queueFull)
    this.shared = new Set();      // works whose name the game lists more than once (planRow): checked after each registration
    this.asked = new Map();       // facility -> its queue's length when the game was last asked whether it is full (readLimits)
    this.atColhen = false;
    this.lastProgress = null;
    this.lastStock = new Counter();
    this.tally = new Counter(plan.earlier);      // 횟수 수행 goals: crafts / works x per_work, the runs before included (user 12-07)
    this.told = new Map();           // 횟수 수행 goals: the done last said to the app (count)
    this.baseline = new Map();       // 횟수 수행 gather goals: the count held when the run first looked
    // the goals other than 양산 on their own (a run with both): stuck while the 양산 goals still run, the user hears it
    // then, not only at the end (user 12-10) - looked at every BASE_CHECK at most (free reads)
    this.base = base;
    this.baseChecked = 0;
    this.baseStuck = null;
    this.initialWings = null;
    this.outstanding = null;      // a gather still running when its loop ended (Python's executor waits for it)
  }

  static async start(api, plan, budget, stop, resume, emit = () => {}, options) {
    const r = new Runner(api, plan, budget, stop, resume, emit, options);
    r.who = await api.who({ fresh: true });
    if (r.who === null) throw new End('현재 캐릭터를 확인할 수 없습니다.');
    r.initialWings = await r.wings();
    return r;
  }

  // fresh: read past the host broker's cache (connector.js) - the checks around paid calls and the run's end; the
  // per-step check may take a read a few seconds old, a changed character is caught at the next paid call anyway
  async validateCharacter(allowLoading = false, fresh = false) {
    let now;
    try {
      now = await this.api.who({ fresh });
    } catch (error) {
      if (allowLoading && error instanceof this.api.GameError && error.code === 'loading') return false;
      throw error;
    }
    if (now === this.who) return true;
    if (now === null && allowLoading) return false;
    // the game reports zeroed vitals while it loads (tools/tasks/gather.py): wait it out as a loading refusal, never
    // as a changed character - a different character is a real value that differs
    if (now === null) throw loadingEnd();
    // a different real value: read once more after a moment (free) and end only if it differs again - one odd read
    // must not end a run (user 12-01: three such ends in a day, character unchanged). The app log's detail says what
    // was read (bag max weight | class - no names).
    const first = now;
    if (await this.stop.wait(this.recheck)) return true;
    let again;
    try {
      again = await this.api.who({ fresh: true });     // a cached first read must not be confirmed by itself
    } catch (error) {
      again = `오류 ${error?.code ?? error?.message ?? error}`;
    }
    if (again === this.who) return true;
    if (again === null) throw loadingEnd();
    throw new End('캐릭터나 접속 상태가 바뀌었습니다.', null, `시작 ${this.who} · 받은 값 ${first} · 다시 읽은 값 ${again}`);
  }

  // the paid attempts so far (main.js keeps them for the agent channel's wings - not logged)
  spend() { this.emit('spend', '', { attempts: this.attempts, billable: this.billableAttempts }); }

  read(command, body = null) { return this.api.call(command, body); }

  async rows(command, body = null, fresh = false) {
    const data = this.api.payloadList(await (fresh ? this.api.call(command, body, { fresh: true }) : this.read(command, body)));
    if (data === null) throw new End(`${command} 응답을 확인할 수 없습니다.`);
    return data;
  }

  // always fresh: every balance read is a measurement (before a paid call, a refusal's charge, the run's spend)
  async wings() {
    for (const row of await this.rows('get_currencies', null, true)) {
      if (row.DisplayName === this.api.WING && Number.isInteger(row.Amount)) return row.Amount;
    }
    throw new End('정령의 날개 잔액을 확인할 수 없습니다.');
  }

  activity() { return this.read('get_activity'); }

  // free: true while the game answers "loading"
  async loading() {
    const result = await this.api.call('get_activity', null, { allowError: true });
    return !!result && typeof result === 'object' && result.error === 'loading';
  }

  async snapshot() {
    await this.validateCharacter();
    const stock = new Counter();
    const usable = new Counter();
    for (const row of await this.rows('get_items')) {
      if (!PLACES.includes(row.Location)) continue;
      const name = row.DisplayName;
      const count = row.Count || 0;
      if (name && Number.isInteger(count) && count > 0) {
        stock.add(name, count);
        if (!row.IsLocked) usable.add(name, count);
      }
    }
    const works = await this.rows('get_altering_works');
    await this.readLimits(works);
    this.lastStock = new Counter(stock);
    this.counting(stock, usable);
    // 아이템 양산: its target again from this stock - every call's output (a great success's extra too) counts (user 12-10);
    // with other goals, from what the goals above it in the list leave (user 12-11)
    if (this.plan.masses.size) this.plan.remeasure(stock, usable, works);
    const progress = this.plan.progress(stock);
    if (progress !== this.lastProgress) { this.lastProgress = progress; this.emit('progress', '', { percent: progress }); }
    return [stock, usable, works];
  }

  // a 횟수 수행 goal's product reads as what this run has done, not the stock: crafts and works from the calls' answers
  // (equipment is not in get_items), items gathered as the rise over the count held when the run first looked
  counting(stock, usable) {
    for (const [name, method] of this.plan.counted) {
      if (method === 'gather' && !this.baseline.has(name)) this.baseline.set(name, stock.get(name));
      const done = method === 'gather' ? this.tally.get(name) + Math.max(0, stock.get(name) - this.baseline.get(name)) : this.tally.get(name);
      stock.set(name, done);
      usable.set(name, done);
    }
    this.tellCounts(stock);
  }

  // the app keeps each 횟수 수행 / 양산 goal's done in the scenario (main.js 'count'): a stopped run goes on from there
  tellCounts(stock = null) {
    const counts = [];
    for (const [name, method] of this.plan.counted) {
      const units = stock ? stock.get(name) : this.tally.get(name);
      const done = Math.floor(units / this.plan.per.get(name));
      if (this.told.get(name) !== done) {
        this.told.set(name, done);
        counts.push({ item: name, method, done, ...(this.plan.masses.has(name) && { mass: true }) });
      }
    }
    if (counts.length) this.emit('count', '', { counts });
  }

  // the other goals alone (this.base): their end's words when nothing moves them - null while they go on or are done
  async baseStall([stock, usable, works], filling, heavy) {
    const action = await this.base.next(stock, usable, works, (n, after) => this.alterable(n, after),
      (n) => (heavy ? false : this.available('get_gatherable_items', 'ToolOk', n)), filling,
      (n) => this.available('get_craftable_items', 'Craftable', n), this.atColhen, false);
    return action.kind === 'stalled' ? stallText(this.base, action) : null;
  }

  // a run with 양산 goals: the others stuck is said once when it happens (user 12-10), the 양산 goals go on around them
  async watchBase(snapshot, filling, heavy) {
    if (!this.base || Date.now() - this.baseChecked < BASE_CHECK) return;
    this.baseChecked = Date.now();
    const text = await this.baseStall(snapshot, filling, heavy);
    if (text && text !== this.baseStuck) this.emit('manual', text);
    this.baseStuck = text;
  }

  async available(command, field, name) {
    const variant = command === 'get_craftable_items' ? this.plan.recipes[name]?.variant : undefined;
    return (await this.rows(command, name)).some((row) => row.DisplayName === name && row[field] && (!variant || row.Variant === variant));
  }

  // how many works each facility's queue holds, from the game (free): it says queue_full or not for a work there. Asked
  // only when a queue's length is new and could be its limit (2 at level 1), so a few reads a run, not one a turn.
  async readLimits(works) {
    for (const facility of this.plan.facilities) {
      const length = works.filter((w) => w.FacilityName === facility).length;
      const known = this.plan.limits.get(facility);
      if (length < 2 || this.asked.get(facility) === length || (known && length < known)) {
        if (length < 2 || (known && length < known)) this.asked.delete(facility);
        continue;
      }
      const name = [...this.plan.products].find((n) => this.plan.recipes[n]?.facility === facility);
      const work = this.plan.workOf(name);
      const rows = (await this.rows('get_alterable_items', work)).filter((row) => row.DisplayName === work);
      if (!rows.length) continue;
      this.asked.set(facility, length);
      this.setLimit(facility, rows.some((row) => row.Reason === 'queue_full') ? length : null, length);
    }
  }

  // full: the queue is full at that length; null: it has room there - a limit at or under it was wrong (a facility
  // raised during the run), one more than it holds is sure
  setLimit(facility, full, length = full) {
    for (const plan of [this.plan, this.base]) {
      if (!plan) continue;
      if (full) plan.limits.set(facility, full);
      else if (plan.limitOf(facility) <= length) plan.limits.set(facility, length + 1);
    }
  }

  // heavy: the bag is at HEAVY or more - nothing is gathered (the plan sees nothing gatherable)
  async choose(filling = false, snapshot = null, gatheringActive = false, heavy = false) {
    const [stock, usable, works] = snapshot ?? await this.snapshot();
    return this.plan.next(stock, usable, works, (n, after) => this.alterable(n, after),
      (n) => (heavy ? false : this.available('get_gatherable_items', 'ToolOk', n)), filling,
      (n) => this.available('get_craftable_items', 'Craftable', n), this.atColhen, gatheringActive);
  }

  async alterable(name, afterCollection) {
    if (this.full.has(this.facilityOf(name))) return false;      // its queue said full: not until its first work is done
    const row = this.planRow((await this.rows('get_alterable_items', name)).filter((r) => r.DisplayName === name), name);
    return !!row && !!(row.Alterable || (afterCollection && ['not_enough_ingredient', 'queue_full'].includes(row.Reason)));
  }

  // two works can share a name (season 3: 대량 가공, or the same product from other materials). execute_altering takes the
  // name only and the game uses the first row (measured 12-17: refused while only the second was possible), so only the
  // first one counts - and only while it is the recipe the plan counts with.
  planRow(rows, name) {
    const recipe = this.plan.recipes[this.plan.names[name]];
    if (rows.length < 2 || !recipe) return rows[0];
    this.shared.add(name);
    const [row] = rows;
    return row.ProducedPerWork === recipe.per_work &&
      (row.MissingIngredients ?? []).every((i) => recipe.inputs[i.DisplayName] === i.Required) ? row : undefined;
  }

  // after a work whose name the game lists more than once was registered (free reads): what it took must be about the
  // plan's recipe - which row the game uses with both possible was never measured. Far off: the run ends, not a second.
  async checkTaken(work) {
    const { inputs } = this.plan.recipes[this.plan.names[work]];
    const before = this.lastStock;
    let taken;
    for (let i = 0; i < 3; i += 1) {
      if (i && await this.stop.wait(this.poll)) return;
      const held = new Counter();
      for (const row of await this.rows('get_items', null, true)) if (Object.hasOwn(inputs, row.DisplayName) && PLACES.includes(row.Location)) held.add(row.DisplayName, row.Count || 0);
      taken = Object.keys(inputs).map((name) => [name, before.get(name) - held.get(name)]);
      if (taken.every(([name, n]) => n >= inputs[name] / 2 && n <= inputs[name] * 2)) return;
    }
    throw new End(`${work} · 게임이 다른 레시피로 가공해 멈췄습니다.`, null,
      `줄어든 재료: ${taken.map(([name, n]) => `${name} ${n} (계획 ${inputs[name]})`).join(' · ')}`);
  }

  async action(command, body = null, paid = false, dispatched = null) {
    await this.validateCharacter(false, paid);
    if (paid) {
      if ((this.billableAttempts + 1) * COST > this.budget) throw new End('정령의 날개 한도 또는 잔액에 도달했습니다.', 'limit');
      this.wingsBefore = await this.wings();      // refusedCost measures a refusal's charge from here
      if (this.wingsBefore < COST) throw new End('정령의 날개 한도 또는 잔액에 도달했습니다.', 'limit');
      await this.validateCharacter(false, true);
    }
    const finished = new Flag();
    if (this.stop.isSet()) throw new End('시나리오를 중지했습니다.');
    if (paid) { this.attempts += 1; this.billableAttempts += 1; this.spend(); }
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
    // a loading screen clears by itself (quiet: no toast, info, webhook only after 10 minutes - user 12-02)
    this.emit('blocked', text, { kind, manual: !observable, ...(kind === 'loading' && { quiet: true }) });
    while (!await this.stop.wait(this.poll)) {
      if (!await this.validateCharacter(true) || await this.loading()) continue;
      if (dialogue(await this.activity())) continue;
      if (observable || this.resume.isSet()) { this.emit('running', '시나리오를 다시 진행합니다.', { resumed: true }); return; }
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
      const observable = kind === 'loading' || (kind !== 'continuous_run_limit' && kind !== 'dead' && dialogue(await this.activity()));
      // loading / a dialogue: wait until it clears
      if (observable) { await this.pause(kind, observable); return; }
      // a popup the connector cannot see closing (AI 연속 실행 확인 창, …) - user 12-02: try again until it is closed
      // (a paid call is refused at once and takes nothing while it is up: tasks/grind.py 2026-11-21, ~1,000 tries in 3 h,
      // 0 wings - measured again each time anyway, refusedCost)
      const end = new End(`${action.name} · ${POPUPS[kind] ?? '게임 팝업'}`, null, [`kind ${kind}`, words.refusal(result).detail].filter(Boolean).join(' · '));
      end.retry = { code: 'blocked', kind, key: action.name, paid: action.kind !== 'collect' };
      throw end;
    } else if (error === 'overweight') {
      // a craft over the bag makes everything and then answers overweight, wings taken (CLAUDE.md, 2026-11-29): not a
      // refusal - the stock is counted again from the game; the run pauses as at FULL
      throw heavyEnd(words.refusal(result).detail);
    } else if (error || ['stopped_by_user', 'stopped'].includes(result.result)) {
      const { text, detail } = words.refusal(result);
      const end = new End(`${action.name} · ${text}`, null, detail);
      if (retryable(error, action.kind)) end.retry = { code: error, key: action.name, paid: action.kind !== 'collect' };
      throw end;
    } else if (action.kind === 'alter' && result.result !== 'started') {
      throw new End(`${action.name} 가공 등록 결과를 확인할 수 없습니다.`);
    } else if (action.kind === 'gather' && !result.gained) {
      throw new End(`${action.name} 채집 수량을 확인할 수 없습니다.`);
    } else {
      this.cleared(action.name);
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
        let snapshot, next;
        try {
          snapshot = await this.snapshot();
          await this.measureWeight();
          next = await this.choose(false, snapshot, true);
        } catch (error) {
          // the gather goes on through a map change's loading: look again next poll (2026-12-01 17:49 ended a run)
          if (this.retryOf(error)?.code === 'loading') continue;
          throw error;
        }
        this.emit('work', '', { path: this.plan.taskPath(action, ...snapshot) });      // the tooltip's usable now (user 12-05)
        // HEAVY: the gather stops (stop_action is free) - user 12-01
        if (this.weight >= HEAVY || ['collect', 'alter', 'craft', 'done'].includes(next.kind) || this.gatherDone(action, snapshot)) {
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
      // the bottles (or what else each try takes) ran out on the way: what was gathered counts, as before season 3 when
      // the game lowered the target instead (the new spec)
      if (result.error === 'required_consumable_missing' && result.gained > 0) result = { ...result, error: undefined };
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

  async craft(action, snapshot = null) {
    await this.measureWeight();
    if (this.weight === null) throw loadingEnd();
    if (this.weight >= FULL) throw heavyEnd();
    const count = Math.min(action.count, this.craftLimits[action.name] ?? MAX_CRAFT_REQUEST);
    const before = this.lastStock.get(action.name);
    const { variant } = this.plan.recipes[action.name];
    const call = this.action('execute_crafting', { displayName: action.name, ...(variant && { variant }), craftCount: count }, true);
    const result = snapshot ? await this.craftCounting(call, Action('craft', action.name, count), snapshot, before) : await call;
    if (this.stop.isSet()) return;
    const ceiling = result.maxCount;
    if (result.error === 'invalid_count' && Number.isInteger(ceiling) && ceiling > 0 && ceiling < count) {
      // the connector refuses a count above the facility limit before spending wings
      this.billableAttempts -= 1;
      this.spend();
      this.craftLimits[action.name] = ceiling;
      return;
    }
    // a counted craft: the call's own count (overweight still made them all - CLAUDE.md 2026-11-29); blocked counts none
    if (this.plan.counted.has(action.name) && (result.result === 'completed' || result.error === 'overweight')) {
      this.tally.add(action.name, (Number.isInteger(result.craftCount) ? result.craftCount : count) * this.plan.recipes[action.name].per_work);
      this.tellCounts();
    }
    await this.inspect(result, action);
    if (result.error === 'blocked' || this.stop.isSet()) return;
    if (result.result !== 'completed') throw new End(`${action.name} 제작 결과를 확인할 수 없습니다.`);
    if (this.plan.counted.has(action.name)) return;
    if ((await this.snapshot())[0].get(action.name) <= before && !await this.stop.wait(this.poll)) {
      if ((await this.snapshot())[0].get(action.name) <= before) throw new End(`${action.name} 제작 후 재고 증가를 확인할 수 없습니다.`);
    }
  }

  // a craft call in flight (user 12-05): each craft's output lands in the storages at once, so a free get_items read
  // every poll (5 s - not under the host broker's shortest cache) says what this call has made so far: the tooltip's
  // (made/amount), from the count held when the run looked. Display only - a read that fails is skipped, the call's
  // own answer decides as before; no read is left running when the call has answered.
  async craftCounting(call, action, snapshot, before) {
    let answered = false;
    const settled = call.then(() => { answered = true; }, () => { answered = true; });
    const show = (made) => this.emit('work', '', { path: this.plan.taskPath(action, ...snapshot, made) });
    show(0);
    while (!answered) {
      await Promise.race([settled, sleep(this.poll)]);
      if (answered) break;
      let held = 0;
      try {
        for (const row of await this.rows('get_items')) {
          if (row.DisplayName === action.name && ['inventory', 'character_storage', 'account_storage'].includes(row.Location) &&
              Number.isInteger(row.Count) && row.Count > 0) held += row.Count;
        }
      } catch {
        continue;
      }
      if (!answered) show(Math.max(0, held - before));
    }
    return call;
  }

  // -> { code, key, detail } when the error is a refusal that clears by waiting, else null
  retryOf(error) {
    if (error instanceof End && error.retry) return { ...error.retry, detail: error.detail };
    if (error instanceof this.api.GameError && words.TRANSIENT.has(error.code)) return { code: error.code, key: READS, paid: false, detail: error.message };
    return null;
  }

  // the wings the last refused paid call took, measured (free get_currencies, read again while the game loads);
  // -> 0 for a free call, null if stopped before it could be read. A paid call that took none is not counted
  // toward the limit (as the connector's invalid_count).
  async refusedCost(retry) {
    if (!retry.paid) return 0;
    for (;;) {
      try {
        const taken = Math.max(0, this.wingsBefore - await this.wings());
        if (!taken) { this.billableAttempts -= 1; this.spend(); }
        return taken;
      } catch (error) {
        if (this.retryOf(error)?.code !== 'loading') throw error;
      }
      if (await this.stop.wait(this.retryFree)) return null;
    }
  }

  // a refusal that clears by waiting: the widget's 일시 중지 (kind 'retry': a toast and the webhook's timer on the first
  // only), wait, and the loop starts over from its free reads. Never ends the run by itself.
  async retry(retry) {
    const { code, key, detail } = retry;
    this.atColhen = false;
    // a gather the refusal cut away from (its stop request refused too) runs to its end before anything else is sent
    if (this.outstanding) await this.outstanding;
    const taken = await this.refusedCost(retry);
    if (taken === null) return;
    const state = this.retries.get(key) ?? { tries: 0, charged: 0 };
    state.tries += 1;
    if (taken) state.charged += 1;
    this.retries.set(key, state);
    const wait = taken ? this.retryCharged[Math.min(state.charged, this.retryCharged.length) - 1] : this.retryFree;
    // an in-game popup (blocked) or a bag short of 분해된 장비 부품: ☰ 재개 tries again at once (manual: the menu shows it)
    const popup = code === 'blocked' || code === TRANSFER_COST;
    this.resume.clear();
    if (popup && retry.kind === 'dead') {
      // 부활 (user 12-02): the user picks the revive option; free get_activity reads tell when the character is up, and
      // only then the loop goes on (planning again from where the revive put the character)
      this.emit('blocked', retryText(code, key, retry.kind), { kind: 'retry', manual: true, retry: state.tries,
        ...(taken && { taken }), ...(detail && { detail }) });
      while (!await this.stop.wait(this.poll)) {
        if (this.resume.isSet()) return;
        const activity = await this.api.call('get_activity', null, { allowError: true });
        if (activity && typeof activity === 'object' && !activity.error && !downed(activity)) return;
      }
      return;
    }
    this.emit('blocked', retryText(code, key, retry.kind), { kind: 'retry', manual: popup, retry: state.tries,
      next: Date.now() + wait, ...(SELF_CLEARING.has(code) && { quiet: true }), ...(taken && { taken }), ...(detail && { detail }) });
    await Flag.any(popup ? [this.stop, this.resume] : [this.stop], wait);
  }

  // the bag's weight in % into this.weight (free get_inventory); a loading game's zeros or an unreadable answer leave
  // the last reading as it was. -> this.weight (null until a reading)
  async measureWeight() {
    const bag = await this.read('get_inventory');
    const current = bag?.CurrentInventoryWeightAsDecimal ?? bag?.CurrentInventoryWeight;
    const limit = bag?.MaxInventoryWeightAsDecimal ?? bag?.MaxInventoryWeight;
    if (typeof current === 'number' && typeof limit === 'number' && current > 0 && limit > 0) this.weight = current / limit * 100;
    return this.weight;
  }

  // the tooltip's extra line (main.js), sent when it changes
  note(text) {
    if (text === this.lastNote) return;
    this.lastNote = text;
    this.emit('note', text);
  }

  // the red pause of a heavy bag: the widget's 일시 중지 + a webhook (kind 'weight'), until the bag is under HEAVY.
  // overweight: the game said so - measured again first. A new whole percent is shown again without a new toast.
  async weightPause(overweight = false, detail = null) {
    this.atColhen = false;
    if (overweight) await this.measureWeight().catch(() => null);
    let shown = null;
    const show = () => {
      const percent = Math.floor(Math.max(this.weight ?? FULL, overweight ? FULL : 0));
      if (percent === shown) return;
      this.emit('blocked', weightText(percent), { kind: 'weight', manual: false, again: shown !== null, ...(shown === null && detail && { detail }) });
      shown = percent;
    };
    show();
    while (!await this.stop.wait(this.weightPoll)) {
      try {
        await this.measureWeight();
      } catch (error) {
        if (this.retryOf(error)?.code === 'loading') continue;
        throw error;
      }
      if (this.weight !== null && this.weight < HEAVY) {
        this.note('');
        this.emit('running', '시나리오를 다시 진행합니다.', { resumed: true });
        return;
      }
      overweight = false;
      show();
    }
  }

  facilityOf(work) { return this.plan.recipes[this.plan.names[work]]?.facility; }

  // an alter refused queue_full (user 12-01): not a pause - make room. A finished work at that facility is collected
  // at once (free); then the next turn registers again. Every one still working is the normal wait: nothing is registered
  // there until the soonest one is done (the tooltip says when; other facilities and crafts go on), then it is collected.
  async queueFull(action, result) {
    this.atColhen = false;
    await this.refusedCost({ paid: true });     // measured; one that took no wings is not counted toward the limit
    const detail = words.refusal(result).detail;
    const facility = this.facilityOf(action.name);
    const works = (await this.rows('get_altering_works')).filter((w) => w.FacilityName === facility);
    if (works.length) { this.setLimit(facility, works.length); this.asked.set(facility, works.length); }
    if (works.some(complete)) { await this.collectAt(works, detail); return; }
    this.full.set(facility, { name: action.name, until: Date.now() + (soonest(works) ?? 60) * SECOND });
    this.emit('running', `${action.name} · 가공 대기열이 가득 차 가장 빠른 완료를 기다립니다.`, { detail });
  }

  // a full facility whose soonest work should be done: collect it (-> true, the turn is used) or look again later
  async serviceFull() {
    for (const [facility, entry] of this.full) {
      if (Date.now() < entry.until) continue;
      const works = (await this.rows('get_altering_works')).filter((w) => w.FacilityName === facility);
      if (works.some(complete)) { await this.collectAt(works); return true; }
      const left = soonest(works);
      if (works.length >= this.plan.limitOf(facility) && left !== null) entry.until = Date.now() + left * SECOND;
      else this.full.delete(facility);
    }
    return false;
  }

  // collect a facility's finished works (free); a refusal follows the retry rules (inspect)
  async collectAt(works, detail = null) {
    const done = works.find(complete);
    this.emit('running', `${done.DisplayName} · 수령 (가공 대기열 자리 만들기)`, { ...(detail && { detail }) });
    const result = await this.action('complete_altering_work', { displayName: done.DisplayName });
    if (this.stop.isSet()) return;
    await this.inspect(result, { kind: 'collect', name: done.DisplayName });
    this.full.delete(done.FacilityName);
  }

  // key went through: its steps start over, and the pause ends when nothing is left waiting
  cleared(key) {
    if (!this.retries.delete(key) || this.retries.size) return;
    this.emit('running', '시나리오를 다시 진행합니다.', { resumed: true });
  }

  async run() {
    try {
      return await this.loop();
    } finally {
      if (this.outstanding) await this.outstanding;      // a gather still running ends first (as the Python executor)
    }
  }

  async loop() {
    const state = { filling: true, notifiedPowder: 0 };
    while (!this.stop.isSet()) {
      try {
        const said = await this.step(state);
        if (said !== undefined) return said;
      } catch (error) {
        if (error instanceof End && error.heavy && !this.stop.isSet()) {
          if (this.outstanding) await this.outstanding;
          await this.weightPause(true, error.detail);
          continue;
        }
        const retry = this.retryOf(error);
        if (!retry || this.stop.isSet()) throw error;
        await this.retry(retry);
      }
    }
    return '시나리오를 중지했습니다.';
  }

  // one turn of the loop: -> the ending text, or undefined to go on
  async step(state) {
    const activity = await this.activity();
    if (dialogue(activity)) { await this.pause('dialogue', true); return undefined; }
    if (downed(activity)) {
      // down before any paid call (free read): the same wait as a call blocked as dead, nothing sent
      const end = new End('캐릭터 쓰러짐');
      end.retry = { code: 'blocked', kind: 'dead', key: READS, paid: false };
      throw end;
    }
    const snapshot = await this.snapshot();
    await this.measureWeight();
    this.cleared(READS);
    if (this.weight >= FULL) { await this.weightPause(); return undefined; }
    const heavy = this.weight >= HEAVY;
    if (await this.serviceFull()) return undefined;
    const waits = [...this.full.values()].map(({ name, until }) =>
      `${name} · 대기열 가득 · 가장 빠른 완료 ${Math.max(1, Math.ceil((until - Date.now()) / 60000))}분 뒤`);
    this.note([heavy ? `가방 무게 ${Math.floor(this.weight)}% · 채집 쉼` : '', ...waits].filter(Boolean).join('\n'));
    const action = await this.choose(state.filling, snapshot, false, heavy);
    if (action.kind === 'done') return this.plan.goals.every((g) => ['count', 'mass'].includes(g.type)) ? DONE_COUNT : DONE;
    // heavy with nothing to make and nothing in the queues: only the user can go on (user 12-01 b)
    if (action.kind === 'stalled' && heavy) { await this.weightPause(); return undefined; }
    if (action.kind === 'stalled') {
      // the other goals' own reason first when they are what is stuck (a run with 양산 goals, user 12-10)
      if (this.base) {
        const text = await this.baseStall(snapshot, state.filling, heavy);
        if (text) {
          if (text !== this.baseStuck) this.emit('manual', text);
          return text;
        }
      }
      return stallText(this.plan, action);
    }
    await this.watchBase(snapshot, state.filling, heavy);
    if (action.kind === 'decompose' && action.count !== state.notifiedPowder) {
      state.notifiedPowder = action.count;
      this.emit('manual', `타닌 가루가 ${action.count}개 부족합니다. 나뭇가지를 직접 분해해 주세요.`);
    }
    if (action.kind === 'wait' || action.kind === 'decompose') {
      this.emit('work', '', { path: this.plan.taskPath(action, ...snapshot) });
      state.filling = false;
      await this.stop.wait(this.poll);
      return undefined;
    }
    const label = { alter: '가공 등록', collect: '수령', gather: '채집', craft: '제작' }[action.kind];
    this.emit('running', `${action.name} · ${label}`, { path: this.plan.taskPath(action, ...snapshot) });
    if (action.kind === 'gather') {
      state.filling = false;
      await this.gather(action);
    } else if (action.kind === 'craft') {
      this.atColhen = false;
      await this.craft(action, snapshot);
    } else {
      this.atColhen = false;
      const command = action.kind === 'alter' ? 'execute_altering' : 'complete_altering_work';
      const result = await this.action(command, { displayName: action.name }, action.kind === 'alter');
      if (this.stop.isSet()) return undefined;
      if (action.kind === 'alter' && result.error === 'queue_full') { await this.queueFull(action, result); return undefined; }
      await this.inspect(result, action);
      const product = this.plan.names[action.name];
      if (action.kind === 'alter' && result.result === 'started' && this.plan.counted.has(product)) {
        this.tally.add(product, this.plan.recipes[product].per_work);
        this.tellCounts();
      }
      if (state.filling !== true && product) state.filling = this.plan.recipes[product].facility;
      if (action.kind === 'alter' && result.result === 'started' && this.shared.has(action.name)) await this.checkTaken(action.name);
    }
    return undefined;
  }
}

// a whole run: { goals, budget } -> emits progress / running / work / blocked / manual / stop-warning, then returns
// { text, spent, attempts, outcome } (spent = the wings actually gone, measured - null if it could not be read;
// outcome = 'done' goals reached | 'stopped' the user's stop | 'limit' wing limit/balance | 'problem' anything else)
async function runScenario({ api, request, recipes, stop, resume, emit, poll, onRunner = () => {} }) {
  const goals = request.goals.filter((g) => g.enabled !== false);
  if (!goals.length) throw new End('실행할 목표를 선택해 주세요.');
  const budget = validateBudget(request.budget);
  // all goals together (user 12-11): a short material goes to the goal higher in the list (Plan.allocation - a 양산 goal
  // makes what the goals above it leave), each facility on its own - a full one does not hold up the goals on another
  const plan = await makePlan(api, goals, recipes);
  const others = goals.filter((g) => g.type !== 'mass');
  const base = others.length && others.length < goals.length ? await makePlan(api, others, recipes) : null;
  const runner = await Runner.start(api, plan, budget, stop, resume, emit, { poll, base });
  onRunner(runner);
  let text, outcome, detail = null, noexe = false;
  try {
    text = await runner.run();
    outcome = stop.isSet() ? 'stopped' : [DONE, DONE_COUNT].includes(text) ? 'done' : 'problem';
  } catch (error) {
    if (!(error instanceof End || error instanceof api.MMError || error instanceof api.GameError)) throw error;
    const said = error instanceof End ? { text: error.message, detail: error.detail } : words.failure(error);
    text = stop.isSet() ? '시나리오를 중지했습니다.' : said.text;
    detail = said.detail;
    noexe = !stop.isSet() && !!said.noexe;
    outcome = stop.isSet() ? 'stopped' : error.code === 'limit' ? 'limit' : 'problem';
  }
  await runner.cancelChain;
  let spent = null;
  try {
    await runner.validateCharacter(false, true);
    spent = runner.attempts ? Math.max(0, runner.initialWings - await runner.wings()) : 0;
  } catch (error) {
    if (!(error instanceof End || error instanceof api.MMError || error instanceof api.GameError)) throw error;
  }
  return { runner, text, spent, attempts: runner.attempts, outcome, detail, ...(noexe && { noexe }) };
}

// a stalled plan's words
function stallText(plan, action) {
  // the list's order (user 12-10): a step a goal before needs the materials of
  if (plan.heldBack) return `${plan.heldBack} · 앞 목표에 쓸 재료라 더 만들지 않습니다.`;
  if (action.name === TANNIN) return `타닌 가루가 ${action.count}개 부족합니다. 나뭇가지를 직접 분해한 뒤 다시 시작해 주세요.`;
  if (action.name) return `${action.name} 부산물을 얻을 수 있는 채집 대상을 시나리오에서 찾지 못했습니다.`;
  return '진행할 수 있는 제작·가공·채집이 없습니다.';
}

// the stock and the works, as the runner reads them (free) - [stock, usable, works]
async function readStock(api) {
  const stock = new Counter();
  const usable = new Counter();
  for (const row of api.payloadList(await api.call('get_items')) ?? []) {
    if (!['inventory', 'character_storage', 'account_storage'].includes(row.Location)) continue;
    const count = row.Count || 0;
    if (row.DisplayName && Number.isInteger(count) && count > 0) {
      stock.add(row.DisplayName, count);
      if (!row.IsLocked) usable.add(row.DisplayName, count);
    }
  }
  const works = api.payloadList(await api.call('get_altering_works'));
  if (works === null) throw new End('get_altering_works 응답을 확인할 수 없습니다.');
  return [stock, usable, works];
}

// a count / 양산 product reads as done (0 for an estimate - none of it is made yet)
function asDone(plan, [stock, usable, works]) {
  const s = new Counter(stock);
  const u = new Counter(usable);
  for (const name of plan.counted.keys()) { s.set(name, 0); u.set(name, 0); }
  return [s, u, works];
}

// what the goals before a 양산 goal leave it (user 12-10): the stockpile goals' targets held back, their and the count
// goals' inputs taken, the steps they make added; an earlier 양산 goal takes what its count takes
async function leftAfter(api, recipes, goals, snapshot) {
  let [stock, usable, works] = snapshot;
  const base = goals.filter((g) => g.type !== 'mass');
  if (base.length) {
    const plan = await makePlan(api, base, recipes);
    [stock, usable] = plan.after(...asDone(plan, [stock, usable, works]));
    for (const [name, target] of plan.targets) {
      if (plan.counted.has(name)) continue;
      stock.set(name, Math.max(0, stock.get(name) - target));
      usable.set(name, Math.max(0, usable.get(name) - target));
    }
    works = [];
  }
  for (const goal of goals.filter((g) => g.type === 'mass')) {
    const plan = await makePlan(api, [goal], recipes);
    const view = asDone(plan, [stock, usable, works]);
    plan.remeasure(...view);
    [stock, usable] = plan.after(...view);
    works = [];
  }
  return [stock, usable, works];
}

// the goal window's 예상 줄 of a 양산 goal (free reads only): { count, short, wings, hours, before }
async function estimateMass(api, recipes, goal, before = []) {
  const plan = await makePlan(api, [goal], recipes);
  const snapshot = await leftAfter(api, recipes, before.filter((g) => g.enabled !== false), await readStock(api));
  const view = asDone(plan, snapshot);
  const { count, short } = plan.remeasure(...view);
  const { calls, seconds } = plan.effort(...view);
  return { count, short, wings: calls * COST, hours: seconds / 3600, before: before.some((g) => g.enabled !== false) };
}

module.exports = { Runner, End, Flag, makePlan, validateBudget, runScenario, estimateMass, dialogue, COST, MAX_BUDGET, RETRY_CHARGED, RETRY_FREE };
