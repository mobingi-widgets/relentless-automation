'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { activeGoals, defaults, goal, validate } = require('../src/scenario-model');

test('both example scenarios are valid and the steel scenario starts selected', () => {
  const initial = defaults();
  assert.deepEqual(validate(initial), initial);
  assert.equal(initial.entries.find((entry) => entry.id === initial.selected).name, '강철괴 800 비축');
});

test('goal quantities are positive integers and options belong to the item and enabled parent', () => {
  const steel = { type: 'stockpile', item: 'steel', quantity: 800, options: ['iron-ore', 'wool', 'coal'] };
  assert.deepEqual(goal(steel).options, ['coal']);
  assert.deepEqual(goal({ ...steel, options: [...steel.options, 'iron'] }).options, ['coal', 'iron', 'iron-ore']);
  assert.throws(() => goal({ ...steel, quantity: 0 }));
  assert.throws(() => goal({ ...steel, quantity: 7.5 }));
  assert.throws(() => validate({ ...defaults(), selected: 'missing' }));
});

test('gathering modes survive saving for selected materials only', () => {
  const kit = { type: 'stockpile', item: 'campfire-kit', quantity: 8, options: ['branch', 'stone'] };
  assert.deepEqual(goal(kit), kit);
  const gatherModes = { branch: 'fast', stone: 'optimal' };
  assert.deepEqual(goal({ ...kit, gatherModes }), { ...kit, gatherModes });
  assert.deepEqual(goal({ ...kit, gatherModes: { branch: 'direct', stone: 'fast' } }), kit);
  assert.deepEqual(goal({ ...kit, options: ['stone'], gatherModes }).gatherModes, { stone: 'optimal' });
});

test('the removed gear part gathering option is dropped from saved goals', () => {
  const grenade = { type: 'stockpile', item: 'grenade-part', quantity: 5, options: ['gear-part', 'mana-herb'] };
  assert.deepEqual(goal(grenade).options, ['mana-herb']);
});

test('advanced goals require the full parent chain and keep hide gathering disabled', () => {
  const wood = { type: 'stockpile', item: 'upper-wood', quantity: 3, options: ['wood', 'log'], gatherModes: { log: 'optimal' } };
  assert.deepEqual(goal(wood).options, []);
  const full = goal({ ...wood, options: ['wood-plus', ...wood.options] });
  assert.deepEqual(full.gatherModes, { log: 'optimal' });
  assert.deepEqual(goal({ type: 'stockpile', item: 'upper-leather', quantity: 3,
    options: ['upper-hide', 'leather-plus', 'leather', 'hide', 'tannin'] }).options, ['tannin', 'leather-plus', 'leather']);
});

test('unchecked goals stay in the scenario but are excluded from runs', () => {
  const state = defaults();
  const entry = state.entries[0];
  entry.goals.push({ ...entry.goals[0], item: 'wood-plus', enabled: false });
  const saved = validate(state).entries[0];
  assert.equal(saved.goals.length, 2);
  assert.deepEqual(activeGoals(saved), [entry.goals[0]]);
  assert.deepEqual(validate({ selected: null, entries: [] }), { selected: null, entries: [] });
});
