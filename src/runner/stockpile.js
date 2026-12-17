// stockpile.js - stockpile planning from the storages and the connector's per-facility altering queues.
// A line-for-line port of the first runner's stockpile.py (user 2026-12-01: the app ships without Python). The plan is
// pure except for the three questions it asks the game on the way - alterable / gatherable / craftable - which may be
// async (the runner asks the connector), so next() and what calls them are async and ask lazily, in the same order.
// test/parity checks this file against test/reference/stockpile.py on generated cases.
'use strict';

// a facility's queue holds 2 - 8 works by its level (the client's table, 12-17: level + 1), and no command says the
// level: the game says when it is full (get_alterable_items' Reason queue_full). The runner asks it and keeps the answer
// in plan.limits (facility -> works); this number only stands in for a facility not asked yet.
const QUEUE_LIMIT = 7;
const MASS_LIMIT = 1000000;      // 아이템 양산: counts looked at, at most (a recipe always takes something - never reached)

const PRODUCTS = {
  steel: ['강철괴', { coal: '석탄', iron: '철괴', 'iron-ore': '철 광석' }],
  cloth: ['옷감+', { wool: '양털', cloth: '옷감', 'cloth-wool': '양털' }],
  'wood-plus': ['목재+', { sap: '나무 진액', wood: '목재', log: '통나무' }],
  'leather-plus': ['가죽+', { tannin: '타닌 가루', leather: '가죽' }],
  'upper-leather': ['상급 가죽', { tannin: '타닌 가루', 'leather-plus': '가죽+', leather: '가죽' }],
  'upper-wood': ['상급 목재', { 'upper-log': '상급 통나무', sap: '나무 진액', 'wood-plus': '목재+', wood: '목재', log: '통나무' }],
  'upper-cloth': ['상급 옷감', { 'upper-wool': '상급 양털', wool: '양털', 'cloth-plus': '옷감+', cloth: '옷감' }],
  'alloy-steel': ['합금강괴', { copper: '동 광석', coal: '석탄', steel: '강철괴', iron: '철괴', 'iron-ore': '철 광석' }],
  'campfire-kit': ['전문 캠프파이어 키트', { branch: '나뭇가지', 'log-plus': '상급 통나무+', stone: '돌멩이' }],
  'grenade-part': ['마법 유탄 부품', { 'mana-herb': '마나 허브' }],
};
const CRAFT_ITEMS = new Set(['campfire-kit', 'grenade-part']);
const GATHER = new Set(['coal', 'copper', 'iron-ore', 'wool', 'upper-wool', 'cloth-wool', 'sap', 'log', 'upper-log',
  'tannin', 'branch', 'log-plus', 'stone', 'mana-herb']);
// The catalog leaves this duration empty. Use the client recipe's base time for queue ordering.
const BASE_SECONDS = { '상급 옷감': 14400 };
const ALTER_RECIPES = {
  목재: { inputs: { 통나무: 10 }, per_work: 3, seconds: 90, facility: '목재 가공 시설' },
  '목재+': { inputs: { 목재: 3, '나무 진액': 4 }, per_work: 3, seconds: 1080, facility: '목재 가공 시설' },
  가죽: { inputs: { 생가죽: 10 }, per_work: 3, seconds: 60, facility: '가죽 가공 시설' },
  '가죽+': { inputs: { 가죽: 3, '타닌 가루': 4 }, per_work: 3, seconds: 960, facility: '가죽 가공 시설' },
};
const STONE_SOURCES = new Set(['석탄', '철 광석', '동 광석']);
const BRANCH = '나뭇가지';
const TANNIN = '타닌 가루';
const COLHEN_WAYPOINT = '상급 통나무+';
const COLHEN_LOG = '통나무';

// Python's Counter: a missing key reads 0; plus() keeps only positive sums (Counter + Counter)
class Counter extends Map {
  constructor(init) {
    super();
    if (init) for (const [k, v] of init instanceof Map ? init : Object.entries(init)) this.set(k, v);
  }
  get(key) { return super.get(key) || 0; }
  add(key, n) { this.set(key, this.get(key) + n); return this; }
  update(other) { for (const [k, v] of other instanceof Map ? other : Object.entries(other)) this.add(k, v); return this; }
  subtract(other) { for (const [k, v] of other instanceof Map ? other : Object.entries(other)) this.add(k, -v); return this; }
  plus(other) {
    const out = new Counter();
    for (const [k, v] of this) if (v + other.get(k) > 0) out.set(k, v + other.get(k));
    for (const [k, v] of other) if (!this.has(k) && v > 0) out.set(k, v);
    return out;
  }
}

const sorted = (items) => [...items].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
// tuple keys (arrays of numbers / booleans / strings), compared element by element like Python
function cmpKey(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    const x = typeof a[i] === 'boolean' ? +a[i] : a[i];
    const y = typeof b[i] === 'boolean' ? +b[i] : b[i];
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}
const sortBy = (items, key) => [...items].sort((a, b) => cmpKey(key(a), key(b)));
const minBy = (items, key) => {
  let best;
  let bestKey;
  for (const item of items) {
    const k = key(item);
    if (best === undefined || cmpKey(k, bestKey) < 0) { best = item; bestKey = k; }
  }
  return best;
};
const floorDiv = (a, b) => Math.floor(a / b);

const complete = (work) => !!(work.IsCompleted || work.State === 'Completed');
const batches = (quantity, size) => floorDiv(Math.max(0, quantity) + size - 1, size);

function compactDuration(seconds) {
  for (const [unit, size] of [['d', 86400], ['h', 3600], ['m', 60]]) {
    if (seconds >= size) return `${floorDiv(seconds, size)}${unit}`;
  }
  return `${seconds}s`;
}

const Action = (kind, name = '', count = 0, byproduct = '', route = '') => Object.freeze({ kind, name, count, byproduct, route });

// a goal's product and its options' materials: the legacy items (PRODUCTS), or any catalog item (user 12-07) whose
// options are "c:<name>" craft · "a:<name>" 가공 · "g:<name>" gather
const generic = (goal) => !Object.hasOwn(PRODUCTS, goal.item);
const productOf = (goal) => (generic(goal) ? [goal.item, Object.fromEntries(goal.options.map((o) => [o, o.slice(2)]))] : PRODUCTS[goal.item]);
const gathers = (option) => GATHER.has(option) || option.startsWith('g:');

class Plan {
  constructor(goals, recipes) {
    this.goals = goals.map((goal) => ({ ...goal, options: goal.options.filter((o) => Object.hasOwn(productOf(goal)[1], o)) }));
    this.recipes = { ...ALTER_RECIPES, ...recipes };
    const R = this.recipes;
    this.names = {};
    for (const [n, r] of Object.entries(R)) this.names[r.work ?? n] = n;
    for (const n of Object.keys(R)) this.names[n] = n;
    this.targets = new Map();
    this.products = new Set();
    this.crafts = new Set();
    this.auto = new Map();
    this.gathered = new Set();      // gather goals: no recipe, the target itself is gathered
    this.counted = new Map();       // 횟수 수행 goals: name -> method; the runner's tally stands in for the stock
    this.per = new Map();           // 횟수 수행 goals: name -> units of one count (per_work for crafts and works, 1 gathered)
    this.earlier = new Map();       // 횟수 수행 goals: name -> what the runs before did, in units
    this.mass = null;               // 아이템 양산 (user 12-10): its product - counted as 횟수 수행, its target set by remeasure()
    this.masses = new Set();        // every 양산 product of the plan (several goals: each part measures its own)
    for (const goal of this.goals) {
      const [name, options] = productOf(goal);
      const counts = goal.type === 'count' || goal.type === 'mass';
      if (goal.type === 'mass') { this.mass = name; this.masses.add(name); }
      // a count goal is in units of the product: crafts / works x per_work, items gathered
      const per = counts && goal.method !== 'gather' ? R[name]?.per_work ?? 1 : 1;
      this.targets.set(name, Math.max(this.targets.get(name) ?? 0, (goal.type === 'mass' ? goal.done ?? 0 : goal.quantity) * per));
      if (counts) {
        this.counted.set(name, goal.method);
        this.per.set(name, per);
        this.earlier.set(name, Math.max(this.earlier.get(name) ?? 0, (goal.done ?? 0) * per));
      }
      for (const o of goal.options) {
        if (gathers(o)) continue;
        this.products.add(options[o]);
        if (o.startsWith('c:')) this.crafts.add(options[o]);
        if (!R[options[o]]) throw new Error(`${options[o]} 레시피를 확인할 수 없습니다.`);
      }
      if (generic(goal) && goal.method === 'gather') { this.gathered.add(name); continue; }
      this.products.add(name);
      if (!R[name]) throw new Error(`${name} 레시피를 확인할 수 없습니다.`);
      if (R[name].kind === 'craft') {
        this.crafts.add(name);
        // the legacy craft items make their 가공 inputs on their own; any other item only what its options say
        this.auto.set(name, generic(goal) ? new Set() : this.alterInputs(name));
        for (const n of this.auto.get(name)) this.products.add(n);
      }
    }
    this.facilities = sorted(new Set([...this.products].filter((n) => !this.crafts.has(n)).map((n) => R[n].facility)));
    this.order = this.producerOrder(this.products);
    this.gatherModes = new Map();
    this.gatherTannin = false;
    for (const goal of this.goals) {
      const options = productOf(goal)[1];
      if (goal.options.includes('tannin') || goal.options.includes(`g:${TANNIN}`)) this.gatherTannin = true;
      for (const [option, mode] of Object.entries(goal.gatherModes ?? {})) {
        if (['stone', 'branch', 'sap', 'tannin', 'log'].includes(option) && goal.options.includes(option)) this.gatherModes.set(options[option], mode);
      }
    }
    const sourceProducts = new Set([...this.targets.keys()].filter((n) => !this.gathered.has(n)));
    if (this.gatherModes.size) for (const name of sourceProducts) for (const n of this.alterInputs(name)) sourceProducts.add(n);
    this.sourceOrder = this.producerOrder(sourceProducts);
    this.rawInputs = new Set(this.sourceOrder.flatMap((name) => Object.keys(R[name].inputs)));
    // the list's order decides who gets a short material (user 12-10): each goal alone, for allocation()
    this.limits = new Map();        // facility -> how many works its queue holds (the runner's, from the game)
    this.kinds = {};                // work name -> { per, bulk, over }: what it yields (makePlan, from the catalog)
    this.parts = goals.length > 1 ? goals.map((goal) => new Plan([goal], recipes)) : null;
    this.alloc = null;
    this.heldBack = null;
  }

  // what each goal may use, in list order (user 12-10): goal k gets what goals 1..k-1 leave - their whole remaining need
  // (sub steps and raw materials; a stockpile target held as it is, a count goal its counts left x its recipe). Works under
  // way count as held. -> [{ needed, left }] per goal, or null for a single goal
  allocation(stock, usable, works) {
    if (!this.parts) return null;
    const key = this.alloc?.key;
    if (key && key[0] === stock && key[1] === usable && key[2] === works) return this.alloc.value;
    let left = usable.plus(this.counts(works));
    const value = [];
    for (const part of this.parts) {
      // the stock as this goal sees it: what is locked stays locked, the rest is what the goals before left
      const view = new Counter();
      for (const name of new Set([...stock.keys(), ...left.keys()])) view.set(name, Math.max(0, stock.get(name) - usable.get(name)) + left.get(name));
      // a 양산 goal: as many as what the goals before it left makes (user 12-11: all goals run together)
      if (part.mass) part.remeasure(view, left, []);
      const [needed] = part.needs(view, left, []);
      const { requirements } = part.lastNeeds;
      value.push({ needed, left });
      const next = new Counter(left);
      for (const [m, n] of requirements) next.set(m, Math.max(0, next.get(m) - n));
      for (const [name, count] of needed) if (!part.targets.has(name)) next.add(name, count * part.recipes[name].per_work);
      for (const [name, target] of part.targets) if (!part.counted.has(name)) next.set(name, Math.max(0, next.get(name) - target));
      left = next;
    }
    value.left = left;
    this.alloc = { key: [stock, usable, works], value };
    return value;
  }

  // how many of name's crafts / works the list's order allows now (at most wanted): what the goals needing it may each
  // make from what is theirs; a step it holds back is kept in heldBack (the run's 앞 목표 words)
  allowedCount(name, wanted, stock, usable, works) {
    const alloc = this.allocation(stock, usable, works);
    if (!alloc) return wanted;
    // a craft waits for a goal's whole part ("crafting waits for the whole goal deficit"), goal by goal in order; a work
    // goes one at a time
    const whole = this.crafts.has(name);
    let allowed = 0;
    for (const { needed, left } of alloc) {
      const n = needed.get(name);
      if (!n) continue;
      const fits = Math.min(n, ...Object.entries(this.recipes[name].inputs).map(([m, per]) => floorDiv(left.get(m), per)));
      if (whole && fits < n) break;
      allowed += fits;
    }
    if (whole && allowed && allowed < wanted) this.partial = name;
    if (allowed < Math.min(wanted, 1) && this.canMake(name, 1, stock, usable)) this.heldBack = name;
    return Math.min(wanted, allowed);
  }

  alterInputs(name) {
    const found = new Set();
    const remaining = Object.keys(this.recipes[name].inputs);
    while (remaining.length) {
      const material = remaining.pop();
      const recipe = this.recipes[material];
      if (recipe && recipe.facility && !found.has(material)) {
        found.add(material);
        remaining.push(...Object.keys(recipe.inputs));
      }
    }
    return found;
  }

  producerOrder(products) {
    const order = [];
    const checking = new Set();
    const visit = (name) => {
      if (checking.has(name)) throw new Error(`${name} 레시피의 재료 순환을 확인하세요.`);
      if (order.includes(name)) return;
      checking.add(name);
      for (const material of sorted(Object.keys(this.recipes[name].inputs).filter((m) => products.has(m)))) visit(material);
      checking.delete(name);
      order.push(name);
    };
    for (const name of sorted(products)) visit(name);
    return order.reverse();
  }

  // each distinct target has equal weight; only stock already held counts (exact, as the Python Fractions)
  progress(stock) {
    const parts = [...this.targets].map(([name, q]) => [BigInt(Math.min(stock.get(name), q)), BigInt(q)]);
    const den = parts.reduce((d, [, q]) => d * q, 1n);
    const num = parts.reduce((s, [a, q]) => s + a * (den / q), 0n);
    return Number((100n * num) / (den * BigInt(this.targets.size)));
  }

  limitOf(facility) { return this.limits.get(facility) ?? QUEUE_LIMIT; }

  counts(works) {
    const result = new Counter();
    for (const work of works) {
      const name = this.names[work.DisplayName];
      if (name !== undefined && this.recipes[name] && this.recipes[name].facility && !this.counted.has(name)) result.add(name, this.yieldOf(work, name));
    }
    return result;
  }

  // what one queued work makes: its own work's yield (the queue's "철괴" is the 대량 가공, 50 - the user put it there). A
  // 대량 가공 of the same name as the normal one ("목재") shows only by its time: longer than the normal one ever takes.
  yieldOf(work, name) {
    const kind = this.kinds[work.DisplayName];
    if (!kind) return this.recipes[name].per_work;
    return kind.bulk && work.RemainingSeconds > kind.over ? kind.bulk : kind.per;
  }

  needs(stock, usable, works, { sources = null, multiplier = 1 } = {}) {
    const pending = this.counts(works);
    let enabled = new Set(this.targets.keys());
    let scavenged = new Set();
    for (const goal of this.goals) {
      const [name, options] = productOf(goal);
      if (stock.get(name) >= this.targets.get(name)) continue;
      for (const n of this.auto.get(name) ?? []) enabled.add(n);
      for (const o of goal.options) (gathers(o) ? scavenged : enabled).add(options[o]);
    }
    let order = this.order;
    if (sources !== null) { order = this.sourceOrder; enabled = new Set(this.sourceOrder); scavenged = sources; }
    const requirements = new Counter();
    const needed = new Counter();
    const total = new Counter();      // what each made material has to reach in all (the tooltip's 보유/필요)
    for (const name of order) {
      if (!enabled.has(name)) continue;
      const recipe = this.recipes[name];
      const required = this.reserve(name, stock, usable, multiplier) + requirements.get(name);
      total.set(name, required);
      needed.set(name, batches(required - usable.get(name) - pending.get(name), recipe.per_work));
      for (const [material, count] of Object.entries(recipe.inputs)) requirements.add(material, count * needed.get(name));
    }
    this.lastNeeds = { requirements, pending, made: new Set(order.filter((n) => enabled.has(n))) };
    const shortage = new Map();
    for (const name of scavenged) {
      if (requirements.get(name) > usable.get(name) + pending.get(name)) shortage.set(name, requirements.get(name) - usable.get(name) - pending.get(name));
    }
    // a gather goal: what the target still lacks, besides what the other goals need of it
    if (sources === null) {
      for (const name of this.gathered) {
        const left = this.targets.get(name) * multiplier - stock.get(name);
        if (left > 0) shortage.set(name, (shortage.get(name) ?? 0) + left);
      }
    }
    return [needed, shortage, total];
  }

  gathering(stock, usable, works) {
    const [needed, shortage] = this.needs(stock, usable, works);
    let powder = 0;
    for (const [name, count] of needed) powder += count * (this.recipes[name].inputs[TANNIN] ?? 0);
    const missing = Math.max(0, powder - usable.get(TANNIN));
    shortage.delete(TANNIN);
    if (!missing) return [shortage, this.gatherModes, 0, 0];
    // reserve the branches already required for the other stockpile goals
    let reserved = 0;
    for (const [name, count] of needed) reserved += count * (this.recipes[name].inputs[BRANCH] ?? 0);
    const spare = Math.max(0, usable.get(BRANCH) - reserved);
    const modes = new Map(this.gatherModes);
    const estimate = batches(2 * missing, 3);
    if (this.gatherTannin && spare < estimate && !shortage.has(BRANCH)) {
      modes.set(BRANCH, modes.get(TANNIN) ?? 'direct');
      shortage.set(BRANCH, reserved + estimate - usable.get(BRANCH));
    }
    return [shortage, modes, missing, spare];
  }

  // 아이템 양산 (user 12-10): what the stock (with the works under way) makes on top of what is done - the most whole
  // counts with nothing short, gathering left out; the sub crafts and works the goal checked are made, for those counts
  // only. -> { count, short: the material that runs out first, or null }. stock / usable read the product as done.
  capacity(stock, usable, works) {
    const name = this.mass;
    const per = this.per.get(name);
    const saved = this.targets.get(name);
    const base = stock.get(name);
    const shortAt = (k) => {
      this.targets.set(name, base + k * per);
      try {
        this.needs(stock, usable, works);
        const { requirements, pending, made } = this.lastNeeds;
        const short = new Map();
        for (const [m, required] of requirements) {
          const held = usable.get(m) + pending.get(m);
          if (!made.has(m) && required > held) short.set(m, held / required);
        }
        return short;
      } finally {
        this.targets.set(name, saved);
      }
    };
    let low = 0;
    let high = 1;
    while (high <= MASS_LIMIT && !shortAt(high).size) { low = high; high *= 2; }
    if (high > MASS_LIMIT) return { count: low, short: null };
    while (high - low > 1) {
      const middle = floorDiv(high + low, 2);
      if (shortAt(middle).size) high = middle;
      else low = middle;
    }
    const short = minBy(shortAt(high).entries(), ([m, ratio]) => [ratio, m]);
    return { count: low, short: short[0] };
  }

  // the 양산 target from the stock now: done + capacity -> the capacity. Several goals: each 양산 goal from what the
  // goals above it leave (allocation) -> null
  remeasure(stock, usable, works) {
    if (this.parts) {
      this.alloc = null;
      this.allocation(stock, usable, works);
      for (const part of this.parts) if (part.mass) this.targets.set(part.mass, part.targets.get(part.mass));
      return null;
    }
    const found = this.capacity(stock, usable, works);
    this.targets.set(this.mass, stock.get(this.mass) + found.count * this.per.get(this.mass));
    this.found = found;
    return found;
  }

  // the calls and hours the 양산 target takes from here (the goal window's 예상 줄): a craft step is one call, a 가공 work
  // one call each; a facility does its works one after another - the longest facility's sum
  effort(stock, usable, works) {
    const [needed] = this.needs(stock, usable, works);
    let calls = 0;
    const seconds = new Map();
    for (const [name, count] of needed) {
      if (!count) continue;
      const recipe = this.recipes[name];
      if (recipe.kind === 'craft' || this.crafts.has(name)) { calls += 1; continue; }
      calls += count;
      seconds.set(recipe.facility, (seconds.get(recipe.facility) ?? 0) + count * this.workSeconds(name));
    }
    return { calls, seconds: Math.max(0, ...seconds.values()) };
  }

  // what is left after the 양산 target is made (the next 양산 goal's estimate starts there): the inputs it takes are
  // gone, the steps it makes add their whole batches
  after(stock, usable, works) {
    const [needed] = this.needs(stock, usable, works);
    const { requirements, pending } = this.lastNeeds;
    const left = [new Counter(stock).plus(pending), new Counter(usable).plus(pending)];
    for (const counter of left) {
      for (const [m, n] of requirements) counter.set(m, Math.max(0, counter.get(m) - n));
      for (const [name, count] of needed) if (!this.masses.has(name)) counter.add(name, count * this.recipes[name].per_work);
    }
    return left;
  }

  reserve(name, stock, usable, multiplier = 1) {
    const locked = stock.get(name) - usable.get(name);
    return Math.max(0, (this.targets.get(name) ?? 0) * multiplier - locked);
  }

  canMake(name, quantity, stock, usable) {
    return Object.entries(this.recipes[name].inputs).every(([m, per]) => usable.get(m) - this.reserve(m, stock, usable) >= per * quantity);
  }

  candidates(facility, stock, usable, works) {
    const [needed] = this.needs(stock, usable, works);
    const names = [...needed].filter(([name, count]) => count && this.recipes[name].facility === facility && this.canMake(name, 1, stock, usable) &&
      this.allowedCount(name, 1, stock, usable, works) > 0).map(([n]) => n);
    // one facility, several goals: the work of the goal higher in the list first (user 12-11)
    const rank = this.ranks(stock, usable, works);
    return sortBy(names, (name) => [rank(name), -this.workSeconds(name), name]);
  }

  // several goals: name -> the place in the list of the first goal that still needs it (0 for one goal)
  ranks(stock, usable, works) {
    const alloc = this.allocation(stock, usable, works);
    return (name) => (alloc ? alloc.findIndex(({ needed }) => needed.get(name) > 0) >>> 0 : 0);
  }

  workSeconds(name) { return this.recipes[name].seconds || BASE_SECONDS[name] || 0; }

  readyCrafts(stock, usable, works) {
    const [needed] = this.needs(stock, usable, works);
    const out = new Map();
    const rank = this.ranks(stock, usable, works);
    for (const name of sortBy(this.crafts, (n) => [rank(n), n])) {
      const count = needed.get(name) && this.allowedCount(name, needed.get(name), stock, usable, works);
      if (count && this.canMake(name, count, stock, usable)) out.set(name, count);
    }
    return out;
  }

  workOf(name) { return this.recipes[name].work ?? name; }

  async next(stock, usable, works, alterable, gatherable, filling = false, craftable = null, atColhen = false, gatheringActive = false) {
    if ([...this.targets].every(([name, count]) => stock.get(name) >= count)) return Action('done');
    this.heldBack = null;
    this.partial = null;           // a craft of the first goals' parts only (allowedCount)
    let running = false;
    let fallback = null;
    const queued = {};
    for (const f of this.facilities) queued[f] = works.filter((w) => w.FacilityName === f);
    const ready = this.crafts.size ? this.readyCrafts(stock, usable, works) : new Map();
    const toCollect = new Set();
    if (this.crafts.size || this.facilities.length > 1) {
      const completed = this.facilities.flatMap((f) => queued[f]).filter(complete);
      const earned = this.counts(completed);
      if (earned.size) {
        const left = works.filter((w) => !completed.includes(w));
        const pStock = stock.plus(earned);
        const pUsable = usable.plus(earned);
        const projected = this.readyCrafts(pStock, pUsable, left);
        const unlocked = new Map([...projected].filter(([n]) => !ready.has(n)));
        for (const facility of this.facilities) {
          if (queued[facility].length >= this.limitOf(facility) || (gatheringActive && queued[facility].some((w) => !complete(w)))) continue;
          for (const name of this.candidates(facility, pStock, pUsable, left)) {
            if (!this.canMake(name, 1, stock, usable) && await alterable(this.workOf(name), true)) {
              if (!unlocked.has(name)) unlocked.set(name, 1);
            }
          }
        }
        for (const [name, count] of unlocked) {
          for (const [material, required] of Object.entries(this.recipes[name].inputs)) {
            if (earned.get(material) && (this.recipes[material] ?? {}).facility !== this.recipes[name].facility &&
                usable.get(material) - this.reserve(material, stock, usable) < required * count) toCollect.add(material);
          }
        }
      }
    }

    let gatherPlan = null;
    const plannedGather = async () => {
      if (gatherPlan === null) gatherPlan = await this.gatherAction(stock, usable, works, gatherable, atColhen);
      return gatherPlan[0];
    };

    for (const facility of this.facilities) {
      const queue = queued[facility];
      const live = queue.some((w) => !complete(w));
      running = running || live;
      const finished = queue.filter(complete);
      // a full queue with finished works (anyone's - an earlier run's too): collected first, whatever is registered next
      // (user 12-11) - only the scenario's own facilities are looked at
      if (queue.length >= this.limitOf(facility) && finished.length && !gatheringActive) return Action('collect', finished[0].DisplayName);
      let earned = new Counter();
      if (finished.length) {
        earned = this.counts(finished);
        if ([...earned.keys()].some((k) => toCollect.has(k))) return Action('collect', finished[0].DisplayName);
      }
      const visiting = !gatheringActive && (filling === true || filling === facility);
      // finished works behind live ones are left for later only to save trips while there is gathering to do (a
      // gather running, or one planned next) - with no gathering they are collected now, full queue or not, and the
      // next turn registers (user 2026-12-01)
      if (live && finished.length && !gatheringActive && !await plannedGather()) return Action('collect', finished[0].DisplayName);
      if (live && !visiting) continue;
      if (finished.length) {
        const remaining = works.filter((w) => !finished.includes(w));
        const refill = [];
        for (const name of this.candidates(facility, stock.plus(earned), usable.plus(earned), remaining)) {
          if (await alterable(this.workOf(name), true)) refill.push(name);
        }
        const reachesGoal = [...this.targets].some(([name, count]) => stock.get(name) < count && count <= stock.get(name) + earned.get(name));
        const completesRun = reachesGoal && [...this.targets].every(([name, count]) => stock.get(name) + earned.get(name) >= count);
        if (!live && (refill.length || completesRun || (reachesGoal && !gatheringActive))) return Action('collect', finished[0].DisplayName);
        const projected = [stock.plus(earned), usable.plus(earned), remaining];
        if (live && await this.addsLongWork(facility, refill, [stock, usable, works], projected, Math.max(0, this.limitOf(facility) - queue.length), finished.length, alterable)) {
          let go = !!await plannedGather();
          if (!go && craftable) for (const name of ready.keys()) if (await craftable(name)) { go = true; break; }
          if (!go) {
            for (const other of this.facilities) {
              if (other !== facility && queued[other].length < this.limitOf(other) && (filling === true || queued[other].every(complete))) {
                let any = false;
                for (const name of this.candidates(other, stock, usable, works)) if (await alterable(this.workOf(name), false)) { any = true; break; }
                if (any) { go = true; break; }
              }
            }
          }
          if (go) return Action('collect', finished[0].DisplayName);
        }
        if (!live && !gatheringActive && [...this.targets].some(([name, count]) => earned.get(name) && stock.get(name) < count)) {
          fallback = Action('collect', finished[0].DisplayName);
        }
      }
      if (!gatheringActive && queue.length < this.limitOf(facility)) {
        for (const product of this.candidates(facility, stock, usable, works)) {
          const work = this.workOf(product);
          if (await alterable(work, false)) return Action('alter', work);
        }
      }
    }
    for (const [name, count] of ready) if (craftable && await craftable(name)) return Action('craft', name, count);
    const action = await plannedGather();
    if (action) return action;
    const [, optimized, powder, spareBranches] = gatherPlan;
    if (fallback) return fallback;
    if (powder && spareBranches >= batches(2 * powder, 3)) return Action('decompose', TANNIN, powder);
    if (running) return Action('wait');
    if (powder) return Action('stalled', TANNIN, powder);
    return Action('stalled', optimized.keys().next().value ?? '');
  }

  async addsLongWork(facility, refill, current, projected, free, reclaimable, alterable) {
    if (!refill.length) return false;
    let longest = -Infinity;
    for (const [name, recipe] of Object.entries(this.recipes)) {
      if (this.products.has(name) && recipe.facility === facility) longest = Math.max(longest, this.workSeconds(name));
    }
    const product = refill[0];
    if (this.workSeconds(product) < longest) return false;
    const recipe = this.recipes[product];
    const capacity = ([stock, usable, works], slots) => {
      const needed = this.needs(stock, usable, works)[0].get(product);
      const materials = Math.min(...Object.entries(recipe.inputs).map(([name, count]) => floorDiv(usable.get(name) - this.reserve(name, stock, usable), count)));
      return Math.min(needed, materials, slots);
    };
    const before = free && await alterable(recipe.work ?? product, false) ? capacity(current, free) : 0;
    return capacity(projected, free + reclaimable) > before;
  }

  async gatherAction(stock, usable, works, gatherable, atColhen) {
    const [shortage, modes, powder, spareBranches] = this.gathering(stock, usable, works);
    const optimized = new Map([...modes].filter(([m, mode]) => shortage.has(m) && (mode === 'optimal' || mode === 'fast')));
    const details = [optimized, powder, spareBranches];
    const colhenLogs = modes.get(COLHEN_LOG) === 'optimal';
    let canRouteLogs = null;          // (Python: evaluated once, here - asked lazily below, same answer)
    const routeLogs = async () => {
      if (canRouteLogs === null) canRouteLogs = !colhenLogs || atColhen || !!await gatherable(COLHEN_WAYPOINT);
      return canRouteLogs;
    };
    // Python computes can_route_logs eagerly before the loops: keep that order of asking
    await routeLogs();

    const atBestSite = (action) => {
      if (!colhenLogs || action.name !== COLHEN_LOG) return action;
      if (atColhen) return Action(action.kind, action.name, action.count, action.byproduct, 'colhen');
      return Action('gather', COLHEN_WAYPOINT, usable.get(COLHEN_WAYPOINT) + 1, action.byproduct || COLHEN_LOG, 'via');
    };

    const routes = new Map();
    for (const material of optimized.keys()) {
      if (material === COLHEN_LOG) continue;
      const useful = material === '돌멩이' ? [...STONE_SOURCES].filter((n) => this.rawInputs.has(n))
        : [...this.rawInputs].filter((n) => n.startsWith('통나무') || n.includes(' 통나무'));
      const route = new Set();
      for (const name of sorted(useful)) if ((name !== COLHEN_LOG || canRouteLogs) && await gatherable(name)) route.add(name);
      routes.set(material, route);
      const action = this.byproductAction(material, route, stock, usable, works, false);
      if (action) return [atBestSite(action), ...details];
    }
    const rest = sortBy([...shortage.keys()].filter((k) => !optimized.has(k)), (name) => [usable.get(name) > 0, -shortage.get(name), name]);
    for (const material of rest) {
      if (await gatherable(material)) {
        const limit = material === BRANCH && powder ? usable.get(material) + shortage.get(material) : 0;
        return [Action('gather', material, limit), ...details];
      }
    }
    for (const [material, mode] of optimized) {
      if (mode === 'fast' || material === COLHEN_LOG) {
        if (atColhen && await gatherable(COLHEN_LOG)) return [Action('gather', COLHEN_LOG, 0, material, 'colhen'), ...details];
        if (await gatherable(COLHEN_WAYPOINT) && await gatherable(COLHEN_LOG)) {
          return [Action('gather', COLHEN_WAYPOINT, usable.get(COLHEN_WAYPOINT) + 1, material, 'via'), ...details];
        }
        continue;
      }
      const action = this.byproductAction(material, routes.get(material), stock, usable, works, true);
      if (action) return [atBestSite(action), ...details];
      if (material === BRANCH && powder && !routes.get(material).size && await gatherable(COLHEN_WAYPOINT)) {
        return [Action('gather', COLHEN_WAYPOINT, 0, BRANCH), ...details];
      }
    }
    return [null, ...details];
  }

  byproductAction(material, sources, stock, usable, works, allowExcess) {
    if (!sources || !sources.size) return null;
    const shortageAt = (multiplier) => this.needs(stock, usable, works, { sources, multiplier })[1];
    let shortage = shortageAt(1);
    if (allowExcess && !shortage.size) {
      let low = 1;
      let high = 2;
      while (!shortageAt(high).size) { low = high; high *= 2; }
      while (high - low > 1) {
        const middle = floorDiv(high + low, 2);
        if (shortageAt(middle).size) high = middle;
        else low = middle;
      }
      shortage = shortageAt(high);
    }
    if (shortage.size) {
      const source = minBy(shortage.keys(), (name) => [usable.get(name) > 0, -shortage.get(name), name]);
      return Action('gather', source, usable.get(source) + shortage.get(source), material);
    }
    return null;
  }

  // a 횟수 수행 goal's line: (done/goal회) for crafts and works, (done/goal개) gathered (user 12-07)
  countLine(name, stock, label) {
    const per = this.per.get(name);
    const n = (value) => value.toLocaleString('en-US');
    const unit = this.counted.get(name) === 'gather' ? '개' : '회';
    // 아이템 양산 (user 12-10): "(5/약 12회) 양산" - the count moves as the stock is measured again
    const mass = this.masses.has(name);
    const goal = `${mass ? '약 ' : ''}${n(this.targets.get(name) / per)}`;
    return `${name} (${n(Math.floor(stock.get(name) / per))}/${goal}${unit}) ${mass && ['제작', '가공'].includes(label) ? '양산' : label}`;
  }

  // The tooltip's path from a goal down to what runs now (user 12-05): a goal line says (held/goal), a material on the
  // way (held/needed - the second number moves when the plan does), a gather (usable now/this gather's aim), the line
  // that runs now its amount this time - a craft call in flight (made: what it has made so far) says (made/amount).
  taskPath(action, stock, usable, works, made = null) {
    let waitLabel = '가공 완료 대기 중';
    if (action.kind === 'wait') {
      const unfinished = works.filter((w) => !complete(w) && this.facilities.includes(w.FacilityName));
      const shown = unfinished.find((w) => this.products.has(this.names[w.DisplayName])) ?? null;
      if (unfinished.length) {
        const facility = (shown ?? unfinished[0]).FacilityName;
        const times = unfinished.filter((w) => w.FacilityName === facility).map((w) => w.RemainingSeconds);
        if (times.every((s) => Number.isInteger(s) && s >= 0)) waitLabel += ` (${compactDuration(times.reduce((a, b) => a + b, 0))})`;
      }
      if (!shown) return [waitLabel];
      action = Action('wait', shown.DisplayName);
    }
    const [needed, , total] = this.needs(stock, usable, works);
    const [shortage, , powder] = this.gathering(stock, usable, works);
    const material = action.byproduct || (this.names[action.name] ?? action.name);
    let terminal = { alter: '가공 등록 중', collect: '수령 중', gather: '채집 중', craft: '제작 중', wait: waitLabel, decompose: '확보 대기 중' }[action.kind];
    const n = (value) => value.toLocaleString('en-US');
    const step = (name, amount, label) => (amount ? `${name} (${n(amount)}개) ${label}` : `${name} ${label}`);
    // (have/of개) - nothing when there is no "of" to show
    const pair = (name, have, of, label) => (of ? `${name} (${n(have)}/${n(of)}개) ${label}` : `${name} ${label}`);
    const trace = (name) => {
      if (name === material) return [name];
      if (name === TANNIN && material === BRANCH && powder && this.gatherTannin) return [name, material];
      if (this.products.has(name) && (action.kind !== 'gather' || needed.get(name))) {
        for (const ingredient of Object.keys(this.recipes[name].inputs)) {
          const path = trace(ingredient);
          if (path.length) return [name, ...path];
        }
      }
      return [];
    };
    let path = [];
    for (const [name, target] of this.targets) {
      if (stock.get(name) < target) {
        const chain = trace(name);
        if (chain.length) { path = chain; break; }
      }
    }
    const labels = [];
    for (const name of path.slice(0, -1)) {
      const recipe = this.recipes[name];
      const kind = this.crafts.has(name) ? '제작' : recipe ? '가공' : '확보';
      if (this.counted.has(name)) labels.push(this.countLine(name, stock, kind));
      else if (this.targets.has(name)) labels.push(pair(name, stock.get(name), this.targets.get(name), kind));
      else if (recipe) labels.push(pair(name, usable.get(name), total.get(name), kind));
      else labels.push(pair(name, usable.get(name), powder && usable.get(name) + powder, kind));      // 타닌 가루 for 나뭇가지
    }
    // a 횟수 수행 goal's own call: its n/N (equipment is not in get_items - no made/amount)
    if (this.counted.has(material) && !action.byproduct && ['craft', 'alter', 'gather'].includes(action.kind)) return [...labels, this.countLine(material, stock, terminal)];
    if (action.kind === 'gather') {
      const short = shortage.get(action.name) ?? 0;
      const aim = action.count || (short && usable.get(action.name) + short);
      if (material !== action.name) {
        const left = shortage.get(material) ?? 0;
        labels.push(pair(material, usable.get(material), left && usable.get(material) + left, '확보'));
      }
      if (action.route === 'via') terminal = '채집 · 콜헨 이동 중';
      return [...labels, pair(action.name, usable.get(action.name), aim, terminal)];
    }
    let quantity = 0;
    if (action.kind === 'collect') {
      const facility = (this.recipes[material] ?? {}).facility;
      quantity = this.counts(works.filter((w) => complete(w) && w.FacilityName === facility)).get(material);
    } else if (action.kind === 'wait') {
      quantity = this.counts(works.filter((w) => !complete(w))).get(material);
    } else if (action.kind === 'decompose') {
      quantity = action.count;
    } else {
      quantity = (action.count || 1) * this.recipes[material].per_work;
      // made goes past the amount on a great success's extra output: shown as it is
      if (action.kind === 'craft' && made !== null) return [...labels, `${action.name} (${n(made)}/${n(quantity)}개) ${terminal}`];
    }
    return [...labels, step(action.name, quantity, terminal)];
  }
}

module.exports = { Plan, Action, Counter, PRODUCTS, CRAFT_ITEMS, GATHER, ALTER_RECIPES, QUEUE_LIMIT, BRANCH, TANNIN, productOf,
  COLHEN_WAYPOINT, COLHEN_LOG, complete, batches, compactDuration };
