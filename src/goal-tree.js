// goal-tree.js - the 재료가 부족할 때 checkboxes of any catalog item (user 12-07), from src/catalog.json's recipes: each
// material once, under the first recipe line that needs it at its shallowest depth; what it can be: "a:<name>" 가공 (a
// work makes it), "c:<name>" craft, "g:<name>" gather (a material both processed and gathered gets both), or a disabled
// "<name> (채집 불가)" line (bought, dropped, or kept only - the run uses what is held). Three levels deep at most, as
// the legacy items. Shared: the goal window (window.goalTree) and the runner's checks (require).
(function (root) {
  'use strict';
  const DEPTH = 3;

  // catalog: { items: [[name, methods, type, grade, equip]], alter: { work: [product, per, seconds, facility, inputs] },
  //            craft: { product: [[per, inputs], ...] } }
  // prefer: { product: work } - the work the runner's own recipes use (runner/recipes.json: 철괴 = 철괴(철 광석))
  function index(catalog, prefer = catalog.prefer ?? {}) {
    const methods = new Map(catalog.items.map((row) => [row[0], row[1]]));
    const all = new Map(); // product -> its works, the preferred one first
    for (const [work, [product]] of Object.entries(catalog.alter)) {
      const list = all.get(product) ?? [];
      if (prefer[product] === work || work === product) list.unshift(work); else list.push(work);
      all.set(product, list);
    }
    // 대량 가공 (season 3, 12-17): a work of another yield - the user's own choice only, so it goes last whatever its
    // name ("철괴" is the bulk one; 철괴(철 광석) stays the recipe and keeps its number in saved goals)
    for (const [product, list] of all) {
      const least = Math.min(...list.map((work) => catalog.alter[work][1]));
      const bulk = (work) => catalog.alter[work][1] > 5 * least;
      all.set(product, [...list.filter((work) => !bulk(work)), ...list.filter(bulk)]);
    }
    const works = new Map([...all].map(([product, list]) => [product, list[0]]));
    return { methods, works, all, catalog };
  }

  // the ways to make one product: craft recipes, or the 가공 works (a product with two works: 철괴(광석) · 철괴(철 광석))
  function recipesOf(ix, name, method) {
    if (method === 'alter') return (ix.all.get(name) ?? []).map((work) => ({ label: work, inputs: ix.catalog.alter[work][4] }));
    if (method === 'craft') return (ix.catalog.craft[name] ?? []).map(([, inputs]) => ({ inputs }));
    return [];
  }

  // the inputs one unit of work needs: method 'alter' (the product's work), 'craft' (recipe n), 'gather' none
  function inputsOf(ix, name, method, recipe = 0) {
    if (method === 'alter') {
      const list = ix.all.get(name);
      return list ? ix.catalog.alter[list[recipe] ?? list[0]][4] : null;
    }
    if (method === 'craft') {
      const list = ix.catalog.craft[name];
      return list ? (list[recipe] ?? list[0])[1] : null;
    }
    return {};
  }

  // how a material is made, the first way: 가공 before craft (the recipe's 가공 work is the cheaper way in)
  function makes(ix, name) {
    const m = ix.methods.get(name) ?? '';
    if (m.includes('a') && ix.works.has(name)) return 'alter';
    if (m.includes('c') && ix.catalog.craft[name]) return 'craft';
    return null;
  }

  // -> [{ id, label, parent?, disabled? }] in display order (parents before their children)
  function options(catalog, name, method, recipe = 0) {
    const ix = catalog.methods ? catalog : index(catalog);
    const top = inputsOf(ix, name, method, recipe);
    if (!top) return [];
    // the shallowest depth of each material
    const depth = new Map([[name, 0]]);
    let level = Object.keys(top);
    for (let d = 1; d <= DEPTH && level.length; d += 1) {
      const next = [];
      for (const m of level) {
        if (depth.has(m)) continue;
        depth.set(m, d);
        const how = makes(ix, m);
        if (how && d < DEPTH) next.push(...Object.keys(inputsOf(ix, m, how)));
      }
      level = next;
    }
    const out = [];
    const placed = new Set([name]);
    const walk = (inputs, d, parent) => {
      for (const m of Object.keys(inputs)) {
        if (placed.has(m) || depth.get(m) !== d) continue;
        placed.add(m);
        const how = makes(ix, m);
        const gathered = (ix.methods.get(m) ?? '').includes('g');
        const at = parent ? { parent } : {};
        if (how) {
          const id = `${how === 'alter' ? 'a' : 'c'}:${m}`;
          out.push({ id, label: `${m} 부족분 ${how === 'alter' ? '가공' : '제작'}`, ...at });
          if (gathered) out.push({ id: `g:${m}`, label: `${m} 부족분 채집`, ...at });
          if (d < DEPTH) walk(inputsOf(ix, m, how), d + 1, id);
        } else if (gathered) {
          out.push({ id: `g:${m}`, label: `${m} 부족분 채집`, ...at });
        } else {
          out.push({ id: `x:${m}`, label: `${m} (채집 불가)`, disabled: true, ...at });
        }
      }
    };
    walk(top, 1, null);
    return out;
  }

  // the saved options: chosen ids whose parents are chosen too, in display order
  function chosen(list, ids) {
    const want = new Set(ids);
    const on = new Set();
    return list.filter(({ id, parent, disabled }) => {
      if (disabled || !want.has(id) || (parent && !on.has(parent))) return false;
      on.add(id);
      return true;
    }).map(({ id }) => id);
  }

  const api = { index, inputsOf, recipesOf, makes, options, chosen, DEPTH };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.goalTree = api;
})(this);
