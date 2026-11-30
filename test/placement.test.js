'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { bounds, horizontalDock, scenarioBounds } = require('../src/placement');

const area = { x: -1000, y: 0, width: 1000, height: 800 };
const game = { x: -900, y: 50, width: 800, height: 700 };

test('the saved position is used when there is no game window', () => {
  const input = { area, position: { appPos: { x: -320, y: 110 } }, size: 48 };
  assert.deepEqual(bounds(input), { x: -320, y: 110, width: 48, height: 48 });
});

test('the docked widget preserves the saved gap', () => {
  const input = { area, game, position: { dock: 'bottom', m: 16, cx: 0.5 }, size: 48 };
  assert.deepEqual(bounds(input), { x: -524, y: 686, width: 48, height: 48 });
});

test('stored coordinates are clamped to the current display work area', () => {
  const input = { area, position: { appPos: { x: -1200, y: 1200 } }, size: 48 };
  assert.deepEqual(bounds(input), { x: -1000, y: 752, width: 48, height: 48 });
});

test('vertical docking remembers the last horizontal side and defaults to right', () => {
  assert.equal(horizontalDock({ dock: 'left', scenarioDockSide: 'right' }), 'left');
  assert.equal(horizontalDock({ dock: 'top', scenarioDockSide: 'left' }), 'left');
  assert.equal(horizontalDock({ dock: 'bottom', scenarioDockSide: 'right' }), 'right');
  assert.equal(horizontalDock({}), 'right');
});

test('the scenario label stays on its assigned side and uses up to 100 pixels', () => {
  const input = { area, widget: { x: -900, y: 50, width: 48, height: 48 }, maxWidth: 100 };
  assert.deepEqual(scenarioBounds({ ...input, side: 'right' }), { x: -861, y: 50, width: 100, height: 48 });
  assert.deepEqual(scenarioBounds({ ...input, side: 'left' }), { x: -991, y: 50, width: 100, height: 48 });
  assert.equal(scenarioBounds({ ...input, area: { ...area, x: -980 }, side: 'left' }).width, 89);
});
