// The Node planner (src/runner/stockpile.js) against the first runner's Python planner (test/reference/stockpile.py) on
// generated cases (user 2026-12-01: the move to Node is checked by comparing both on the same input). Same action, the
// same game questions asked in the same order, the same gathering(), task path and progress. Needs Python: skipped
// without it (the shipped app has none). PARITY_CASES=n for more cases, PARITY_SEED for another run.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Plan, Action, Counter, PRODUCTS, ALTER_RECIPES } = require('../src/runner/stockpile');
const RECIPES = require('../src/runner/recipes.json');

const PY = process.env.MOBINGI_PYTHON || 'python';
const hasPython = spawnSync(PY, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8', windowsHide: true }).stdout?.trim() === '3';
const COUNT = Number(process.env.PARITY_CASES) || 600;
let seed = Number(process.env.PARITY_SEED) || 20261201;

// a small deterministic generator (mulberry32)
function rand() {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (list) => list[Math.floor(rand() * list.length)];
const some = (list, p = 0.5) => list.filter(() => rand() < p);

const KIT = { kind: 'craft', per_work: 1, inputs: { 나뭇가지: 5, '상급 통나무+': 4, 돌멩이: 10 } };
const GRENADE = { kind: 'craft', per_work: 5, inputs: { '마나 허브': 20 } };
const ALL = { ...ALTER_RECIPES, ...RECIPES, '전문 캠프파이어 키트': KIT, '마법 유탄 부품': GRENADE };
const MATERIALS = [...new Set([...Object.keys(ALL), ...Object.values(ALL).flatMap((r) => Object.keys(r.inputs)),
  ...Object.values(PRODUCTS).flatMap(([, o]) => Object.values(o))])];
const WORKS = Object.entries(ALL).filter(([, r]) => r.facility).map(([n, r]) => [r.work ?? n, r.facility]);
const MODES = ['direct', 'optimal', 'fast'];

function makeCase() {
  const items = some(Object.keys(PRODUCTS), 0.3);
  if (!items.length) items.push(pick(Object.keys(PRODUCTS)));
  const goals = items.map((item) => {
    const keys = Object.keys(PRODUCTS[item][1]);
    const options = some([...keys, ...(rand() < 0.1 ? ['hide', 'gear-part'] : [])], 0.6);
    const gatherModes = {};
    for (const o of ['stone', 'branch', 'sap', 'tannin', 'log']) if (rand() < 0.35) gatherModes[o] = pick(MODES);
    return { item, quantity: pick([1, 3, 4, 9, 30, 90, 200]), options, ...(rand() < 0.7 ? { gatherModes } : {}) };
  });
  const recipes = { ...RECIPES };
  if (items.includes('campfire-kit')) recipes['전문 캠프파이어 키트'] = KIT;
  if (items.includes('grenade-part')) recipes['마법 유탄 부품'] = GRENADE;
  const stock = {};
  const usable = {};
  for (const m of some(MATERIALS, 0.45)) {
    stock[m] = pick([0, 1, 3, 5, 10, 20, 40, 100, 300, int(0, 500)]);
    usable[m] = rand() < 0.15 ? int(0, stock[m]) : stock[m];
  }
  const works = [];
  for (const [name, facility] of some(WORKS, 0.25)) {
    for (let i = int(1, 7); i > 0; i -= 1) {
      const done = rand() < 0.5;
      works.push({ DisplayName: name, FacilityName: facility, IsCompleted: done, ...(rand() < 0.8 ? { RemainingSeconds: done ? 0 : int(1, 90000) } : {}) });
    }
  }
  const names = [...MATERIALS, ...WORKS.map(([n]) => n)];
  const facilities = [...new Set(WORKS.map(([, f]) => f))];
  return {
    goals, recipes, stock, usable, works,
    alter: some(names, 0.6), alterAfter: some(names, 0.5), gather: some(names, 0.6), craft: some(names, 0.6),
    filling: pick([false, true, pick(facilities)]), useCraftable: rand() < 0.7, atColhen: rand() < 0.25, gatheringActive: rand() < 0.3,
  };
}

const uncounted = (line) => line.replace(/ \([0-9,]+(?:\/[0-9,]+)?개\)/g, '');

// ordered: the list's order decides who gets a short material (user 12-10, Plan.allocation) - the Python planner has no
// such rule, so a case is compared with it as the planner was before (parts off), and the ordered run is checked apart
async function runJs(c, ordered = false) {
  const out = {};
  let plan;
  try { plan = new Plan(c.goals, c.recipes); } catch { return { error: true }; }
  if (!ordered) plan.parts = null;
  const stock = new Counter(c.stock);
  const usable = new Counter(c.usable);
  const calls = [];
  const alterable = (name, after) => { calls.push(['alter', name, after]); return c.alter.includes(name) || (after && c.alterAfter.includes(name)); };
  const gatherable = (name) => { calls.push(['gather', name]); return c.gather.includes(name); };
  const craftable = (name) => { calls.push(['craft', name]); return c.craft.includes(name); };
  let action = null;
  try {
    action = await plan.next(stock, usable, c.works, alterable, gatherable, c.filling, c.useCraftable ? craftable : null, c.atColhen, c.gatheringActive);
    out.action = { ...action };
  } catch { out.action = { error: true }; }
  out.calls = calls;
  const [shortage, modes, powder, spare] = plan.gathering(stock, usable, c.works);
  const sortObj = (m) => Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  out.gathering = [sortObj(shortage), sortObj(modes), powder, spare];
  out.progress = plan.progress(stock);
  if (action && !['done', 'stalled'].includes(action.kind)) out.path = plan.taskPath(action, stock, usable, c.works);
  out.wait = plan.taskPath(Action('wait'), stock, usable, c.works);
  if (ordered) Object.assign(out, { heldBack: plan.heldBack, partial: plan.partial });
  return out;
}

test('the Node planner decides as the Python one on generated cases', { skip: !hasPython && 'no Python 3 here' }, async () => {
  const cases = Array.from({ length: COUNT }, makeCase);
  const py = spawnSync(PY, ['-B', path.join(__dirname, 'reference', 'plan_cases.py')], {
    input: JSON.stringify(cases), encoding: 'utf8', windowsHide: true, maxBuffer: 256 << 20, env: { ...process.env, PYTHONUTF8: '1' } });
  assert.equal(py.status, 0, py.stderr);
  const expected = JSON.parse(py.stdout);
  const kinds = {};
  let reordered = 0;
  for (let i = 0; i < cases.length; i += 1) {
    const got = await runJs(cases[i]);
    // the list's order: the same decision, or one it explains - a step held back for a goal before (heldBack), or a
    // craft of fewer (that goal's part only)
    const ordered = await runJs(cases[i], true);
    if (!got.error && !got.action?.error && !ordered.action?.error) {
      const same = JSON.stringify(ordered.action) === JSON.stringify(got.action);
      if (!same) {
        reordered += 1;
        const fewer = ordered.action.kind === 'craft' && (ordered.partial === ordered.action.name ||
          (got.action.kind === 'craft' && ordered.action.name === got.action.name && ordered.action.count < got.action.count));
        assert.ok(ordered.heldBack || fewer, `case ${i}: the order changed the decision unexplained: ${JSON.stringify([got.action, ordered.action])}`);
      }
      if (cases[i].goals.length === 1) assert.ok(same, `case ${i}: one goal - the order cannot matter`);
    }
    const want = expected[i];
    if (want.error || got.error) { assert.equal(!!got.error, !!want.error, `case ${i}: refused on one side only`); continue; }
    if (want.action.error || got.action.error) { assert.equal(!!got.action.error, !!want.action.error, `case ${i}: next() threw on one side only`); continue; }
    kinds[want.action.kind] = (kinds[want.action.kind] || 0) + 1;
    // the task path's counts left the Python's on 12-05 (have/of, stockpile.test.js): its lines and their order still match
    for (const out of [got, want]) for (const key of ['path', 'wait']) if (out[key]) out[key] = out[key].map(uncounted);
    assert.deepEqual(got, want,`case ${i} differs: ${JSON.stringify(cases[i])}`);
  }
  // the cases must reach every kind of decision, or the comparison proves little
  for (const kind of ['alter', 'collect', 'gather', 'craft', 'wait', 'done', 'stalled']) assert.ok(kinds[kind] > 0, `no case ended in ${kind}: ${JSON.stringify(kinds)}`);
  console.log(`parity: ${cases.length} cases`, kinds, `· the list's order changed ${reordered}`);
});
