'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { activeGoals, defaults, examples, legacyDefaults, goal, validate } = require('../src/scenario-model');

test('a new install starts with no scenario; the examples stay valid for older settings that never saved', () => {
  assert.deepEqual(validate(defaults()), { selected: null, entries: [] });
  assert.deepEqual(examples().map((entry) => entry.name), ['강철괴 800 비축', '옷감+ 72개 비축']);
  const legacy = legacyDefaults();
  assert.deepEqual(validate(legacy), legacy);
  assert.equal(legacy.entries.find((entry) => entry.id === legacy.selected).name, '강철괴 800 비축');
  examples()[0].name = 'changed';
  assert.equal(examples()[0].name, '강철괴 800 비축', 'a fresh copy each time');
});

test('goal quantities are positive integers and options belong to the item and enabled parent', () => {
  const steel = { type: 'stockpile', item: 'steel', quantity: 800, options: ['iron-ore', 'wool', 'coal'] };
  assert.deepEqual(goal(steel).options, ['coal']);
  assert.deepEqual(goal({ ...steel, options: [...steel.options, 'iron'] }).options, ['coal', 'iron', 'iron-ore']);
  assert.throws(() => goal({ ...steel, quantity: 0 }));
  assert.throws(() => goal({ ...steel, quantity: 7.5 }));
  assert.throws(() => validate({ ...legacyDefaults(), selected: 'missing' }));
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
  const state = legacyDefaults();
  const entry = state.entries[0];
  entry.goals.push({ ...entry.goals[0], item: 'wood-plus', enabled: false });
  const saved = validate(state).entries[0];
  assert.equal(saved.goals.length, 2);
  assert.deepEqual(activeGoals(saved), [entry.goals[0]]);
  assert.deepEqual(validate({ selected: null, entries: [] }), { selected: null, entries: [] });
});
